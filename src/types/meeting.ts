export type SourceLanguage = 'auto' | 'th' | 'en' | 'ja';

export type MeetingStatus = 'draft' | 'finalized';

export interface ActionItem {
  taskTh: string;
  taskEn: string;
  owner: string;
  dueDate: string;
  completed: boolean;
}

export interface MeetingRecord {
  id: string;
  ownerId: string;
  titleTh: string;
  titleEn: string;
  meetingDate: string;
  durationSeconds: number;
  sourceLanguage: SourceLanguage;
  detectedLanguages: string;
  participants: string;
  transcript: string;
  summaryTh: string;
  summaryEn: string;
  keyDecisionsTh: string[];
  keyDecisionsEn: string[];
  actionItems: ActionItem[];
  status: MeetingStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
  localUpdatedAtIso?: string;
}

export interface GeneratedMinutesPayload {
  transcript?: string;
  titleTh: string;
  titleEn: string;
  detectedLanguages: string;
  participants: string;
  summaryTh: string;
  summaryEn: string;
  keyDecisionsTh: string[];
  keyDecisionsEn: string[];
  actionItems: ActionItem[];
}
