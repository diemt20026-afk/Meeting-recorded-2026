import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from './firebase';
import type { ActionItem, MeetingRecord } from '../types/meeting';

const LOCAL_STORAGE_KEY = 'scribenote_local_meetings_v1';

export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `mtg_${Date.now()}`;
}

export function generateMeetingId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return sanitizeId(`mtg_${Date.now()}_${rand}`);
}

export function sanitizeActionItems(items: ActionItem[]): ActionItem[] {
  return (items || []).slice(0, 40).map((item) => ({
    taskTh: String(item.taskTh || '').slice(0, 500),
    taskEn: String(item.taskEn || '').slice(0, 500),
    owner: String(item.owner || 'TBD').slice(0, 120),
    dueDate: String(item.dueDate || 'TBD').slice(0, 40),
    completed: Boolean(item.completed),
  }));
}

export function sanitizeMeetingPayload(meeting: MeetingRecord, uid: string) {
  const id = sanitizeId(meeting.id);
  const ownerId = sanitizeId(uid);
  const sourceLanguage = ['auto', 'th', 'en', 'ja'].includes(meeting.sourceLanguage)
    ? meeting.sourceLanguage
    : 'auto';
  const status: MeetingRecord['status'] =
    meeting.status === 'finalized' ? 'finalized' : 'draft';
  const durationSeconds = Math.max(
    0,
    Math.min(86400, Math.round(Number(meeting.durationSeconds) || 0))
  );

  return {
    id,
    ownerId,
    titleTh: (meeting.titleTh || 'บันทึกการประชุม').trim().slice(0, 200) || 'บันทึกการประชุม',
    titleEn: (meeting.titleEn || 'Meeting Minutes').trim().slice(0, 200) || 'Meeting Minutes',
    meetingDate:
      (meeting.meetingDate || new Date().toISOString().slice(0, 10)).slice(0, 40),
    durationSeconds,
    sourceLanguage,
    detectedLanguages: (meeting.detectedLanguages || 'Thai').slice(0, 100),
    participants: (meeting.participants || '').slice(0, 500),
    transcript: (meeting.transcript || '').slice(0, 120000),
    summaryTh: (meeting.summaryTh || '').slice(0, 40000),
    summaryEn: (meeting.summaryEn || '').slice(0, 40000),
    keyDecisionsTh: (meeting.keyDecisionsTh || [])
      .slice(0, 30)
      .map((s) => String(s).slice(0, 500)),
    keyDecisionsEn: (meeting.keyDecisionsEn || [])
      .slice(0, 30)
      .map((s) => String(s).slice(0, 500)),
    actionItems: sanitizeActionItems(meeting.actionItems || []),
    status,
  };
}

export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName: (user.displayName || user.email || 'User').slice(0, 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listMeetingsFromFirestore(uid: string): Promise<MeetingRecord[]> {
  const path = `users/${uid}/meetings`;
  try {
    const q = query(
      collection(db, 'users', uid, 'meetings'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snapshot = await getDocs(q);
    const results = snapshot.docs.map((d) => {
      const data = d.data() as MeetingRecord;
      return {
        ...data,
        id: d.id,
      };
    });

    results.sort((a, b) => {
      const aTime = extractEpochMs(a.updatedAt) || Date.parse(a.meetingDate) || 0;
      const bTime = extractEpochMs(b.updatedAt) || Date.parse(b.meetingDate) || 0;
      return bTime - aTime;
    });

    return results;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function extractEpochMs(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return 0;
}

export async function saveMeetingToFirestore(
  uid: string,
  meeting: MeetingRecord,
  isNew: boolean
): Promise<MeetingRecord> {
  await ensureUserProfile({
    uid,
    displayName: meeting.participants || 'Workspace User',
  } as User);

  const sanitized = sanitizeMeetingPayload(meeting, uid);
  const path = `users/${uid}/meetings/${sanitized.id}`;
  const ref = doc(db, 'users', uid, 'meetings', sanitized.id);

  try {
    if (isNew) {
      await setDoc(ref, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        titleTh: sanitized.titleTh,
        titleEn: sanitized.titleEn,
        meetingDate: sanitized.meetingDate,
        participants: sanitized.participants,
        transcript: sanitized.transcript,
        summaryTh: sanitized.summaryTh,
        summaryEn: sanitized.summaryEn,
        keyDecisionsTh: sanitized.keyDecisionsTh,
        keyDecisionsEn: sanitized.keyDecisionsEn,
        actionItems: sanitized.actionItems,
        updatedAt: serverTimestamp(),
      });
    }
    return {
      ...sanitized,
      localUpdatedAtIso: new Date().toISOString(),
    };
  } catch (error) {
    handleFirestoreError(error, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function updateMeetingActionItemsInFirestore(
  uid: string,
  meetingId: string,
  actionItems: ActionItem[]
): Promise<void> {
  const id = sanitizeId(meetingId);
  const path = `users/${uid}/meetings/${id}`;
  const ref = doc(db, 'users', uid, 'meetings', id);
  try {
    await updateDoc(ref, {
      actionItems: sanitizeActionItems(actionItems),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function finalizeMeetingInFirestore(
  uid: string,
  meetingId: string
): Promise<void> {
  const id = sanitizeId(meetingId);
  const path = `users/${uid}/meetings/${id}`;
  const ref = doc(db, 'users', uid, 'meetings', id);
  try {
    await updateDoc(ref, {
      status: 'finalized',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteMeetingFromFirestore(
  uid: string,
  meetingId: string
): Promise<void> {
  const id = sanitizeId(meetingId);
  const path = `users/${uid}/meetings/${id}`;
  const ref = doc(db, 'users', uid, 'meetings', id);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function loadLocalMeetings(): MeetingRecord[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MeetingRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalMeetings(meetings: MeetingRecord[]): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(meetings.slice(0, 30)));
  } catch {
    // Ignore storage quota errors
  }
}
