import { useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  Download,
  FileText,
  LogIn,
  LogOut,
  Menu,
  Mic,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { AudioCaptureStudio } from './components/AudioCaptureStudio';
import { MinutesViewer } from './components/MinutesViewer';
import { exportMeetingToWord } from './lib/exportWord';
import { auth, googleProvider } from './lib/firebase';
import {
  deleteMeetingFromFirestore,
  finalizeMeetingInFirestore,
  generateMeetingId,
  listMeetingsFromFirestore,
  loadLocalMeetings,
  saveLocalMeetings,
  saveMeetingToFirestore,
} from './lib/meetingsStore';
import type {
  GeneratedMinutesPayload,
  MeetingRecord,
  SourceLanguage,
} from './types/meeting';

type WorkspaceView = 'capture' | 'minutes' | 'transcript';
type StatusFilter = 'all' | 'draft' | 'finalized';

function formatShortDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [meetings, setMeetings] = useState<MeetingRecord[]>(() =>
    loadLocalMeetings()
  );
  const [persistedIds, setPersistedIds] = useState<Set<string>>(new Set());
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(
    null
  );
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>('capture');

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isLoadingMeetings, setIsLoadingMeetings] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [unsavedIds, setUnsavedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);

      if (nextUser) {
        setIsLoadingMeetings(true);
        try {
          const remoteMeetings = await listMeetingsFromFirestore(nextUser.uid);
          const remoteIds = new Set(remoteMeetings.map((m) => m.id));
          setPersistedIds(remoteIds);
          setMeetings(remoteMeetings);
          if (remoteMeetings.length > 0 && !selectedMeetingId) {
            setSelectedMeetingId(remoteMeetings[0].id);
            setWorkspaceView('minutes');
          }
        } catch (err) {
          console.error('Failed to load meetings from Firestore:', err);
        } finally {
          setIsLoadingMeetings(false);
        }
      } else {
        const local = loadLocalMeetings();
        setPersistedIds(new Set());
        setMeetings(local);
      }
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedMeeting = useMemo(
    () => meetings.find((m) => m.id === selectedMeetingId) || null,
    [meetings, selectedMeetingId]
  );

  const filteredMeetings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return meetings.filter((m) => {
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (!q) return true;
      return (
        m.titleTh.toLowerCase().includes(q) ||
        m.titleEn.toLowerCase().includes(q) ||
        m.participants.toLowerCase().includes(q) ||
        m.summaryTh.toLowerCase().includes(q) ||
        m.summaryEn.toLowerCase().includes(q)
      );
    });
  }, [meetings, searchQuery, statusFilter]);

  async function handleSignIn() {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('popup-closed-by-user')) {
        setAuthError('ไม่สามารถเข้าสู่ระบบด้วย Google ได้ กรุณาลองใหม่อีกครั้ง');
      }
    }
  }

  async function handleSignOut() {
    await signOut(auth);
    setSelectedMeetingId(null);
    setWorkspaceView('capture');
  }

  async function handleMinutesGenerated(
    payload: GeneratedMinutesPayload & {
      durationSeconds: number;
      sourceLanguage: SourceLanguage;
      meetingDate: string;
    }
  ) {
    const newId = generateMeetingId();
    const record: MeetingRecord = {
      id: newId,
      ownerId: user?.uid || 'local_guest',
      titleTh: payload.titleTh || 'บันทึกการประชุม',
      titleEn: payload.titleEn || 'Meeting Minutes',
      meetingDate: payload.meetingDate || new Date().toISOString().slice(0, 10),
      durationSeconds: Math.round(payload.durationSeconds || 0),
      sourceLanguage: payload.sourceLanguage || 'auto',
      detectedLanguages: payload.detectedLanguages || 'Thai',
      participants: payload.participants || '',
      transcript: payload.transcript || '',
      summaryTh: payload.summaryTh || '',
      summaryEn: payload.summaryEn || '',
      keyDecisionsTh: payload.keyDecisionsTh || [],
      keyDecisionsEn: payload.keyDecisionsEn || [],
      actionItems: payload.actionItems || [],
      status: 'draft',
      localUpdatedAtIso: new Date().toISOString(),
    };

    if (user) {
      setIsSaving(true);
      try {
        const saved = await saveMeetingToFirestore(user.uid, record, true);
        setPersistedIds((prev) => new Set(prev).add(saved.id));
        setMeetings((prev) => [saved, ...prev]);
        setSelectedMeetingId(saved.id);
        setWorkspaceView('minutes');
      } finally {
        setIsSaving(false);
      }
    } else {
      const updated = [record, ...meetings];
      setMeetings(updated);
      saveLocalMeetings(updated);
      setSelectedMeetingId(record.id);
      setWorkspaceView('minutes');
    }
  }

  function handleChangeMeeting(updated: MeetingRecord) {
    setMeetings((prev) =>
      prev.map((m) => (m.id === updated.id ? updated : m))
    );
    if (!user) {
      const next = meetings.map((m) => (m.id === updated.id ? updated : m));
      saveLocalMeetings(next);
    } else {
      setUnsavedIds((prev) => new Set(prev).add(updated.id));
    }
  }

  async function handleSaveMeeting(meeting: MeetingRecord) {
    if (!user) {
      const next = meetings.map((m) => (m.id === meeting.id ? meeting : m));
      saveLocalMeetings(next);
      setUnsavedIds((prev) => {
        const copy = new Set(prev);
        copy.delete(meeting.id);
        return copy;
      });
      return;
    }

    setIsSaving(true);
    try {
      const isNew = !persistedIds.has(meeting.id);
      const saved = await saveMeetingToFirestore(user.uid, meeting, isNew);
      setPersistedIds((prev) => new Set(prev).add(saved.id));
      setMeetings((prev) =>
        prev.map((m) => (m.id === saved.id ? saved : m))
      );
      setUnsavedIds((prev) => {
        const copy = new Set(prev);
        copy.delete(meeting.id);
        return copy;
      });
    } finally {
      setIsSaving(false);
    }
  }

  async function handleFinalizeMeeting(meeting: MeetingRecord) {
    if (user) {
      setIsSaving(true);
      try {
        const isNew = !persistedIds.has(meeting.id);
        await saveMeetingToFirestore(user.uid, meeting, isNew);
        await finalizeMeetingInFirestore(user.uid, meeting.id);
        setPersistedIds((prev) => new Set(prev).add(meeting.id));
      } finally {
        setIsSaving(false);
      }
    }

    const finalized: MeetingRecord = { ...meeting, status: 'finalized' };
    const next = meetings.map((m) => (m.id === meeting.id ? finalized : m));
    setMeetings(next);
    if (!user) {
      saveLocalMeetings(next);
    }
    setUnsavedIds((prev) => {
      const copy = new Set(prev);
      copy.delete(meeting.id);
      return copy;
    });
  }

  async function handleDeleteMeeting(meetingId: string) {
    if (user && persistedIds.has(meetingId)) {
      await deleteMeetingFromFirestore(user.uid, meetingId);
    }
    const remaining = meetings.filter((m) => m.id !== meetingId);
    setMeetings(remaining);
    if (!user) {
      saveLocalMeetings(remaining);
    }
    if (selectedMeetingId === meetingId) {
      if (remaining.length > 0) {
        setSelectedMeetingId(remaining[0].id);
        setWorkspaceView('minutes');
      } else {
        setSelectedMeetingId(null);
        setWorkspaceView('capture');
      }
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar: Strict 3-Zone Contract */}
      <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-8 sticky top-0 z-20">
        {/* Zone 1: Single-line Brand Wordmark */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setSidebarOpen((prev) => !prev)}
            aria-label="เปิดเมนูรายการประชุม"
            className="lg:hidden p-2 text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100"
          >
            {sidebarOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceView('capture')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ScribeNote
          </button>
        </div>

        {/* Zone 2: Concise Single-Line Navigation Links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={() => setWorkspaceView('capture')}
            className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
              workspaceView === 'capture'
                ? 'text-indigo-700 border-indigo-600'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            บันทึกเสียงใหม่
          </button>
          <button
            type="button"
            disabled={!selectedMeeting}
            onClick={() => selectedMeeting && setWorkspaceView('minutes')}
            className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 disabled:opacity-40 ${
              workspaceView === 'minutes' && selectedMeeting
                ? 'text-indigo-700 border-indigo-600'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            รายงานสองภาษา
          </button>
          <button
            type="button"
            disabled={!selectedMeeting}
            onClick={() => selectedMeeting && setWorkspaceView('transcript')}
            className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 disabled:opacity-40 ${
              workspaceView === 'transcript' && selectedMeeting
                ? 'text-indigo-700 border-indigo-600'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            บทถอดเสียง
          </button>
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="flex items-center gap-3 shrink-0">
          {selectedMeeting && workspaceView !== 'capture' ? (
            <button
              type="button"
              onClick={() =>
                exportMeetingToWord(selectedMeeting, {
                  mode: 'bilingual',
                  includeTranscript: true,
                })
              }
              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              ส่งออก Word (.docx)
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setWorkspaceView('capture')}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              บันทึกการประชุมใหม่
            </button>
          )}
        </div>
      </header>

      {/* Main Workspace Container */}
      <div className="flex-1 flex relative">
        {/* Left Sidebar Navigation */}
        <aside
          className={`${
            sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
          } fixed lg:static inset-y-16 left-0 z-30 w-[276px] shrink-0 bg-white border-r border-slate-200 flex flex-col transition-transform duration-200`}
        >
          <div className="p-4 border-b border-slate-200 space-y-3">
            <button
              type="button"
              onClick={() => {
                setWorkspaceView('capture');
                setSidebarOpen(false);
              }}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Mic className="w-4 h-4" />
              การประชุมใหม่
            </button>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหาบันทึกการประชุม..."
                className="w-full pl-9 pr-3 py-1.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
              {(
                [
                  { id: 'all', label: 'ทั้งหมด' },
                  { id: 'draft', label: 'ฉบับร่าง' },
                  { id: 'finalized', label: 'ยืนยันแล้ว' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Meeting List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {isLoadingMeetings ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3].map((n) => (
                  <div
                    key={n}
                    className="h-14 bg-slate-100 rounded-lg animate-pulse"
                  />
                ))}
              </div>
            ) : filteredMeetings.length === 0 ? (
              <div className="p-6 text-center space-y-2">
                <FileText className="w-7 h-7 text-slate-300 mx-auto" />
                <p className="text-sm font-medium text-slate-700">
                  {meetings.length === 0
                    ? 'ยังไม่มีบันทึกการประชุม'
                    : 'ไม่พบรายการที่ตรงกับคำค้นหา'}
                </p>
                <p className="text-xs text-slate-500 leading-relaxed">
                  {meetings.length === 0
                    ? 'เริ่มบันทึกเสียงหรืออัปโหลดไฟล์เสียงเพื่อสร้างรายงานอัตโนมัติ'
                    : 'ลองเปลี่ยนคำค้นหาหรือตัวกรองสถานะ'}
                </p>
              </div>
            ) : (
              filteredMeetings.map((item) => {
                const active =
                  selectedMeetingId === item.id && workspaceView !== 'capture';
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSelectedMeetingId(item.id);
                      if (workspaceView === 'capture') {
                        setWorkspaceView('minutes');
                      }
                      setSidebarOpen(false);
                    }}
                    className={`w-full text-left px-4 py-3.5 transition-colors space-y-1 ${
                      active
                        ? 'bg-indigo-50/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <p
                      className={`text-sm font-medium truncate ${
                        active ? 'text-indigo-900' : 'text-slate-900'
                      }`}
                    >
                      {item.titleTh}
                    </p>
                    <div className="flex items-center gap-1.5 text-xs text-slate-500 tabular-nums truncate">
                      <span>{item.meetingDate}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatShortDuration(item.durationSeconds || 0)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {item.status === 'finalized' ? 'ยืนยันแล้ว' : 'ร่าง'}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Account / Cloud Sync Footer */}
          <div className="p-4 border-t border-slate-200 bg-slate-50/70 space-y-2">
            {!authReady ? (
              <div className="h-9 bg-slate-200/70 rounded-lg animate-pulse" />
            ) : user ? (
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-900 truncate">
                    {user.displayName || user.email}
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    ซิงค์ข้อมูลบนคลาวด์แล้ว
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  aria-label="ออกจากระบบ"
                  className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 rounded-lg transition-colors shrink-0"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={handleSignIn}
                  className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  เข้าสู่ระบบ Google เพื่อซิงค์คลาวด์
                </button>
                {authError && (
                  <p className="text-xs text-red-600">{authError}</p>
                )}
              </div>
            )}
          </div>
        </aside>

        {/* Mobile Backdrop */}
        {sidebarOpen && (
          <div
            onClick={() => setSidebarOpen(false)}
            className="fixed inset-0 bg-slate-900/25 z-20 lg:hidden"
          />
        )}

        {/* Main Viewport */}
        <main className="flex-1 min-w-0 overflow-y-auto">
          {workspaceView === 'capture' || !selectedMeeting ? (
            <AudioCaptureStudio onMinutesGenerated={handleMinutesGenerated} />
          ) : (
            <MinutesViewer
              meeting={selectedMeeting}
              activeTab={workspaceView === 'transcript' ? 'transcript' : 'minutes'}
              onTabChange={(tab) => setWorkspaceView(tab)}
              onChangeMeeting={handleChangeMeeting}
              onSaveMeeting={handleSaveMeeting}
              onFinalizeMeeting={handleFinalizeMeeting}
              onDeleteMeeting={handleDeleteMeeting}
              isSaving={isSaving}
              hasUnsavedChanges={unsavedIds.has(selectedMeeting.id)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
