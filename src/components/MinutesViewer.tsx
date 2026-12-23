import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Languages,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import { fetchApiJson } from '../lib/apiClient';
import { exportMeetingToWord, type ExportLanguageMode } from '../lib/exportWord';
import type { ActionItem, GeneratedMinutesPayload, MeetingRecord } from '../types/meeting';

interface MinutesViewerProps {
  meeting: MeetingRecord;
  activeTab: 'minutes' | 'transcript';
  onTabChange: (tab: 'minutes' | 'transcript') => void;
  onChangeMeeting: (updated: MeetingRecord) => void;
  onSaveMeeting: (meeting: MeetingRecord) => Promise<void>;
  onFinalizeMeeting: (meeting: MeetingRecord) => Promise<void>;
  onDeleteMeeting: (meetingId: string) => Promise<void>;
  isSaving: boolean;
  hasUnsavedChanges: boolean;
}

type BilingualView = 'both' | 'th' | 'en';

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const MinutesViewer: React.FC<MinutesViewerProps> = ({
  meeting,
  activeTab,
  onTabChange,
  onChangeMeeting,
  onSaveMeeting,
  onFinalizeMeeting,
  onDeleteMeeting,
  isSaving,
  hasUnsavedChanges,
}) => {
  const [bilingualView, setBilingualView] = useState<BilingualView>('both');
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [includeTranscriptInWord, setIncludeTranscriptInWord] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [isResummarizing, setIsResummarizing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const isFinalized = meeting.status === 'finalized';

  async function handleExportWord(mode: ExportLanguageMode) {
    setExportMenuOpen(false);
    setIsExporting(true);
    setActionError(null);
    try {
      await exportMeetingToWord(meeting, {
        mode,
        includeTranscript: includeTranscriptInWord,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'ไม่สามารถสร้างไฟล์ Word ได้'
      );
    } finally {
      setIsExporting(false);
    }
  }

  async function handleRetranslate(direction: 'th_to_en' | 'en_to_th') {
    if (isFinalized) return;
    setIsTranslating(true);
    setActionError(null);
    try {
      const data = await fetchApiJson<{
        translatedTitle?: string;
        translatedSummary?: string;
        translatedDecisions?: string[];
        translatedTasks?: string[];
      }>(
        '/api/meetings/translate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            direction,
            title: direction === 'th_to_en' ? meeting.titleTh : meeting.titleEn,
            summary: direction === 'th_to_en' ? meeting.summaryTh : meeting.summaryEn,
            decisions:
              direction === 'th_to_en' ? meeting.keyDecisionsTh : meeting.keyDecisionsEn,
            tasks: meeting.actionItems.map((i) =>
              direction === 'th_to_en' ? i.taskTh : i.taskEn
            ),
          }),
        },
        'การแปลภาษาไม่สำเร็จ'
      );

      const translatedTasks = Array.isArray(data.translatedTasks)
        ? (data.translatedTasks as string[])
        : [];
      const nextActionItems = meeting.actionItems.map((item, idx) => ({
        ...item,
        ...(direction === 'th_to_en'
          ? { taskEn: translatedTasks[idx] ?? item.taskEn }
          : { taskTh: translatedTasks[idx] ?? item.taskTh }),
      }));

      onChangeMeeting({
        ...meeting,
        ...(direction === 'th_to_en'
          ? {
              titleEn: data.translatedTitle || meeting.titleEn,
              summaryEn: data.translatedSummary || meeting.summaryEn,
              keyDecisionsEn: Array.isArray(data.translatedDecisions)
                ? data.translatedDecisions
                : meeting.keyDecisionsEn,
            }
          : {
              titleTh: data.translatedTitle || meeting.titleTh,
              summaryTh: data.translatedSummary || meeting.summaryTh,
              keyDecisionsTh: Array.isArray(data.translatedDecisions)
                ? data.translatedDecisions
                : meeting.keyDecisionsTh,
            }),
        actionItems: nextActionItems,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการแปล');
    } finally {
      setIsTranslating(false);
    }
  }

  async function handleResummarizeFromTranscript() {
    if (isFinalized || !meeting.transcript.trim()) return;
    setIsResummarizing(true);
    setActionError(null);
    try {
      const data = await fetchApiJson<GeneratedMinutesPayload>(
        '/api/meetings/summarize-transcript',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transcript: meeting.transcript,
            participants: meeting.participants,
            titleHint: meeting.titleTh,
            meetingDate: meeting.meetingDate,
          }),
        },
        'ไม่สามารถสรุปรายงานใหม่ได้'
      );
      onChangeMeeting({
        ...meeting,
        titleTh: data.titleTh || meeting.titleTh,
        titleEn: data.titleEn || meeting.titleEn,
        detectedLanguages: data.detectedLanguages || meeting.detectedLanguages,
        summaryTh: data.summaryTh || meeting.summaryTh,
        summaryEn: data.summaryEn || meeting.summaryEn,
        keyDecisionsTh: data.keyDecisionsTh || [],
        keyDecisionsEn: data.keyDecisionsEn || [],
        actionItems: data.actionItems || [],
      });
      onTabChange('minutes');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'สรุปรายงานใหม่ไม่สำเร็จ');
    } finally {
      setIsResummarizing(false);
    }
  }

  function handleDecisionChange(lang: 'th' | 'en', index: number, value: string) {
    if (isFinalized) return;
    if (lang === 'th') {
      const next = [...meeting.keyDecisionsTh];
      next[index] = value;
      onChangeMeeting({ ...meeting, keyDecisionsTh: next });
    } else {
      const next = [...meeting.keyDecisionsEn];
      next[index] = value;
      onChangeMeeting({ ...meeting, keyDecisionsEn: next });
    }
  }

  function handleAddDecision() {
    if (isFinalized) return;
    onChangeMeeting({
      ...meeting,
      keyDecisionsTh: [...meeting.keyDecisionsTh, ''],
      keyDecisionsEn: [...meeting.keyDecisionsEn, ''],
    });
  }

  function handleRemoveDecision(index: number) {
    if (isFinalized) return;
    onChangeMeeting({
      ...meeting,
      keyDecisionsTh: meeting.keyDecisionsTh.filter((_, idx) => idx !== index),
      keyDecisionsEn: meeting.keyDecisionsEn.filter((_, idx) => idx !== index),
    });
  }

  function handleActionItemChange(
    index: number,
    patch: Partial<ActionItem>
  ) {
    if (isFinalized) return;
    const next = meeting.actionItems.map((item, idx) =>
      idx === index ? { ...item, ...patch } : item
    );
    onChangeMeeting({ ...meeting, actionItems: next });
  }

  function handleAddActionItem() {
    if (isFinalized) return;
    onChangeMeeting({
      ...meeting,
      actionItems: [
        ...meeting.actionItems,
        {
          taskTh: '',
          taskEn: '',
          owner: '',
          dueDate: '',
          completed: false,
        },
      ],
    });
  }

  function handleRemoveActionItem(index: number) {
    if (isFinalized) return;
    onChangeMeeting({
      ...meeting,
      actionItems: meeting.actionItems.filter((_, idx) => idx !== index),
    });
  }

  async function handleCopyTranscript() {
    try {
      await navigator.clipboard.writeText(meeting.transcript);
      setCopiedTranscript(true);
      setTimeout(() => setCopiedTranscript(false), 2000);
    } catch {
      // Ignore clipboard failures
    }
  }

  return (
    <div className="max-w-6xl mx-auto py-8 px-6 space-y-8">
      {/* Document Header & Metadata */}
      <div className="border-b border-slate-200 pb-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="flex-1 min-w-0 space-y-2">
            <input
              type="text"
              value={meeting.titleTh}
              readOnly={isFinalized}
              onChange={(e) =>
                onChangeMeeting({ ...meeting, titleTh: e.target.value })
              }
              aria-label="หัวข้อการประชุมภาษาไทย"
              className="w-full text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 bg-transparent border-0 p-0 focus:outline-none focus:ring-0"
            />
            <input
              type="text"
              value={meeting.titleEn}
              readOnly={isFinalized}
              onChange={(e) =>
                onChangeMeeting({ ...meeting, titleEn: e.target.value })
              }
              aria-label="Meeting title in English"
              className="w-full text-base sm:text-lg font-medium text-slate-500 bg-transparent border-0 p-0 focus:outline-none focus:ring-0"
            />
          </div>

          {/* Primary Document Actions */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {!isFinalized && (
              <button
                type="button"
                onClick={() => onSaveMeeting(meeting)}
                disabled={isSaving}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {isSaving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                {hasUnsavedChanges ? 'บันทึกการแก้ไข*' : 'บันทึกแล้ว'}
              </button>
            )}

            {/* Word Export Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setExportMenuOpen((prev) => !prev)}
                disabled={isExporting}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                ส่งออก Word (.docx)
              </button>

              {exportMenuOpen && (
                <div className="absolute right-0 mt-2 w-72 bg-white border border-slate-200 rounded-xl shadow-lg p-2 z-30 space-y-1">
                  <div className="px-3 py-2 border-b border-slate-100">
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeTranscriptInWord}
                        onChange={(e) =>
                          setIncludeTranscriptInWord(e.target.checked)
                        }
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      แนบบทถอดเสียงฉบับเต็มท้ายเอกสาร
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleExportWord('bilingual')}
                    className="w-full text-left px-3 py-2 text-sm text-slate-800 hover:bg-slate-50 rounded-lg transition-colors"
                  >
                    ส่งออกสองภาษา (ไทย + English)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportWord('th')}
                    className="w-full text-left px-3 py-2 text-sm text-slate-800 hover:bg-slate-50 rounded-lg transition-colors"
                  >
                    ส่งออกเฉพาะภาษาไทย (Thai Only)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportWord('en')}
                    className="w-full text-left px-3 py-2 text-sm text-slate-800 hover:bg-slate-50 rounded-lg transition-colors"
                  >
                    ส่งออกเฉพาะภาษาอังกฤษ (English Only)
                  </button>
                </div>
              )}
            </div>

            {!isFinalized ? (
              !confirmFinalize ? (
                <button
                  type="button"
                  onClick={() => setConfirmFinalize(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-emerald-700 bg-white border border-slate-200 rounded-lg hover:bg-emerald-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  ยืนยันรายงาน
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5">
                  <span className="text-xs font-medium text-emerald-900 whitespace-nowrap">
                    ล็อกรายงานถาวร?
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      setConfirmFinalize(false);
                      await onFinalizeMeeting(meeting);
                    }}
                    className="px-2 py-1 text-xs font-medium text-white bg-emerald-700 rounded hover:bg-emerald-800 whitespace-nowrap"
                  >
                    ยืนยัน
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmFinalize(false)}
                    className="px-2 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
                  >
                    ยกเลิก
                  </button>
                </div>
              )
            ) : (
              <span className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-700 whitespace-nowrap">
                <Lock className="w-3.5 h-3.5" />
                ยืนยันแล้ว (Finalized)
              </span>
            )}
          </div>
        </div>

        {/* Clean Unboxed Metadata Line (Zero-Pill Discipline) */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 tabular-nums">
          <span>วันที่ {meeting.meetingDate}</span>
          <span aria-hidden="true">·</span>
          <span>ระยะเวลา {formatDuration(meeting.durationSeconds || 0)}</span>
          <span aria-hidden="true">·</span>
          <span>ภาษาในเสียง: {meeting.detectedLanguages || meeting.sourceLanguage}</span>
          <span aria-hidden="true">·</span>
          <span>
            สถานะ: {isFinalized ? 'ยืนยันสมบูรณ์' : 'ฉบับร่าง (แก้ไขได้)'}
          </span>
          {meeting.participants && (
            <>
              <span aria-hidden="true">·</span>
              <span>ผู้เข้าร่วม: {meeting.participants}</span>
            </>
          )}
        </div>

        {/* Workspace Toolbar: Sub-tabs & Language View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => onTabChange('minutes')}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'minutes'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText className="w-4 h-4" />
              รายงานสรุปการประชุม
            </button>
            <button
              type="button"
              onClick={() => onTabChange('transcript')}
              className={`inline-flex items-center gap-2 px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'transcript'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Languages className="w-4 h-4" />
              บทถอดเสียง (TH / EN / JA)
            </button>
          </div>

          <div className="flex items-center gap-3">
            {activeTab === 'minutes' && (
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => setBilingualView('both')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    bilingualView === 'both'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  เทียบสองภาษา (TH + EN)
                </button>
                <button
                  type="button"
                  onClick={() => setBilingualView('th')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    bilingualView === 'th'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  ภาษาไทย
                </button>
                <button
                  type="button"
                  onClick={() => setBilingualView('en')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    bilingualView === 'en'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  English
                </button>
              </div>
            )}

            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-500 hover:text-red-600 transition-colors whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                ลบ
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1">
                <span className="text-xs text-red-800 whitespace-nowrap">
                  ลบบันทึกนี้?
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    setConfirmDelete(false);
                    await onDeleteMeeting(meeting.id);
                  }}
                  className="px-2 py-0.5 text-xs font-medium text-white bg-red-600 rounded hover:bg-red-700"
                >
                  ลบ
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2 py-0.5 text-xs text-slate-600 hover:text-slate-900"
                >
                  ยกเลิก
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="p-4 bg-red-50 border border-red-200 rounded-xl text-sm text-red-800 flex items-center justify-between gap-4"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-xs font-medium underline shrink-0"
          >
            ปิด
          </button>
        </div>
      )}

      {activeTab === 'minutes' ? (
        <div className="space-y-8">
          {/* Participants & Date Editable Strip */}
          {!isFinalized && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-white border border-slate-200 rounded-xl p-4">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-500">
                  ผู้เข้าร่วมประชุม (Participants)
                </span>
                <input
                  type="text"
                  value={meeting.participants}
                  onChange={(e) =>
                    onChangeMeeting({ ...meeting, participants: e.target.value })
                  }
                  placeholder="ระบุรายชื่อผู้เข้าร่วม..."
                  maxLength={500}
                  className="w-full px-3 py-1.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-500">
                  วันที่ประชุม (Meeting Date)
                </span>
                <input
                  type="date"
                  value={meeting.meetingDate}
                  onChange={(e) =>
                    onChangeMeeting({ ...meeting, meetingDate: e.target.value })
                  }
                  className="w-full px-3 py-1.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                />
              </label>
            </div>
          )}

          {/* Executive Summary & Discussion Points */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-slate-900">
                สรุปเนื้อหาการประชุม
              </h2>
              {!isFinalized && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleRetranslate('th_to_en')}
                    disabled={isTranslating}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    {isTranslating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    แปลไทย → English
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRetranslate('en_to_th')}
                    disabled={isTranslating}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    {isTranslating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    แปล English → ไทย
                  </button>
                </div>
              )}
            </div>

            <div
              className={`grid gap-6 ${
                bilingualView === 'both'
                  ? 'grid-cols-1 lg:grid-cols-2'
                  : 'grid-cols-1'
              }`}
            >
              {(bilingualView === 'both' || bilingualView === 'th') && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
                  <div className="text-xs font-semibold text-indigo-700">
                    ฉบับภาษาไทย (Thai Minutes)
                  </div>
                  <textarea
                    value={meeting.summaryTh}
                    readOnly={isFinalized}
                    onChange={(e) =>
                      onChangeMeeting({ ...meeting, summaryTh: e.target.value })
                    }
                    rows={12}
                    className="w-full text-sm text-slate-800 leading-relaxed bg-transparent border-0 p-0 resize-y focus:outline-none focus:ring-0"
                  />
                </div>
              )}

              {(bilingualView === 'both' || bilingualView === 'en') && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
                  <div className="text-xs font-semibold text-indigo-700">
                    English Translation
                  </div>
                  <textarea
                    value={meeting.summaryEn}
                    readOnly={isFinalized}
                    onChange={(e) =>
                      onChangeMeeting({ ...meeting, summaryEn: e.target.value })
                    }
                    rows={12}
                    className="w-full text-sm text-slate-800 leading-relaxed bg-transparent border-0 p-0 resize-y focus:outline-none focus:ring-0"
                  />
                </div>
              )}
            </div>
          </section>

          {/* Key Decisions */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">
                มติที่ประชุมที่สำคัญ / Key Decisions
              </h2>
              {!isFinalized && (
                <button
                  type="button"
                  onClick={handleAddDecision}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 rounded-lg hover:bg-indigo-100 transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  เพิ่มมติที่ประชุม
                </button>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {Math.max(
                meeting.keyDecisionsTh.length,
                meeting.keyDecisionsEn.length
              ) === 0 ? (
                <p className="p-5 text-sm text-slate-500">
                  ยังไม่มีรายการมติที่ประชุม
                </p>
              ) : (
                Array.from({
                  length: Math.max(
                    meeting.keyDecisionsTh.length,
                    meeting.keyDecisionsEn.length
                  ),
                }).map((_, idx) => (
                  <div
                    key={idx}
                    className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-3 items-start"
                  >
                    <span className="lg:col-span-1 text-xs font-mono text-slate-400 tabular-nums pt-2">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    {(bilingualView === 'both' || bilingualView === 'th') && (
                      <div
                        className={
                          bilingualView === 'both'
                            ? 'lg:col-span-5'
                            : 'lg:col-span-10'
                        }
                      >
                        <input
                          type="text"
                          value={meeting.keyDecisionsTh[idx] || ''}
                          readOnly={isFinalized}
                          onChange={(e) =>
                            handleDecisionChange('th', idx, e.target.value)
                          }
                          placeholder="มติที่ประชุม (ภาษาไทย)..."
                          className="w-full px-3 py-1.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                        />
                      </div>
                    )}
                    {(bilingualView === 'both' || bilingualView === 'en') && (
                      <div
                        className={
                          bilingualView === 'both'
                            ? 'lg:col-span-5'
                            : 'lg:col-span-10'
                        }
                      >
                        <input
                          type="text"
                          value={meeting.keyDecisionsEn[idx] || ''}
                          readOnly={isFinalized}
                          onChange={(e) =>
                            handleDecisionChange('en', idx, e.target.value)
                          }
                          placeholder="Key decision (English)..."
                          className="w-full px-3 py-1.5 text-sm text-slate-700 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
                        />
                      </div>
                    )}
                    {!isFinalized && (
                      <div className="lg:col-span-1 flex justify-end pt-1.5">
                        <button
                          type="button"
                          onClick={() => handleRemoveDecision(idx)}
                          aria-label="ลบมติ"
                          className="p-1 text-slate-400 hover:text-red-600 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Action Items Data Table */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">
                รายการงานที่ต้องติดตาม / Action Items
              </h2>
              {!isFinalized && (
                <button
                  type="button"
                  onClick={handleAddActionItem}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 rounded-lg hover:bg-indigo-100 transition-colors whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  เพิ่มรายการงาน
                </button>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4 w-10 text-center">สถานะ</th>
                    {(bilingualView === 'both' || bilingualView === 'th') && (
                      <th className="py-2.5 px-4">งานที่ต้องดำเนินการ (ไทย)</th>
                    )}
                    {(bilingualView === 'both' || bilingualView === 'en') && (
                      <th className="py-2.5 px-4">Action Item (English)</th>
                    )}
                    <th className="py-2.5 px-4 w-40">ผู้รับผิดชอบ</th>
                    <th className="py-2.5 px-4 w-36">กำหนดส่ง</th>
                    {!isFinalized && <th className="py-2.5 px-3 w-12" />}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {meeting.actionItems.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-6 px-4 text-center text-slate-500"
                      >
                        ยังไม่มีรายการงานที่ต้องติดตาม
                      </td>
                    </tr>
                  ) : (
                    meeting.actionItems.map((item, idx) => (
                      <tr
                        key={idx}
                        className="hover:bg-slate-50/70 transition-colors"
                      >
                        <td className="py-2.5 px-4 text-center">
                          <input
                            type="checkbox"
                            checked={item.completed}
                            disabled={isFinalized}
                            onChange={(e) =>
                              handleActionItemChange(idx, {
                                completed: e.target.checked,
                              })
                            }
                            aria-label={`ทำเครื่องหมายงานที่ ${idx + 1} เสร็จสิ้น`}
                            className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                        </td>
                        {(bilingualView === 'both' || bilingualView === 'th') && (
                          <td className="py-2 px-4">
                            <input
                              type="text"
                              value={item.taskTh}
                              readOnly={isFinalized}
                              onChange={(e) =>
                                handleActionItemChange(idx, {
                                  taskTh: e.target.value,
                                })
                              }
                              placeholder="รายละเอียดงาน..."
                              className={`w-full px-2 py-1 bg-transparent border border-transparent hover:border-slate-200 focus:border-indigo-400 focus:bg-white rounded focus:outline-none ${
                                item.completed
                                  ? 'line-through text-slate-400'
                                  : 'text-slate-900'
                              }`}
                            />
                          </td>
                        )}
                        {(bilingualView === 'both' || bilingualView === 'en') && (
                          <td className="py-2 px-4">
                            <input
                              type="text"
                              value={item.taskEn}
                              readOnly={isFinalized}
                              onChange={(e) =>
                                handleActionItemChange(idx, {
                                  taskEn: e.target.value,
                                })
                              }
                              placeholder="Task in English..."
                              className={`w-full px-2 py-1 bg-transparent border border-transparent hover:border-slate-200 focus:border-indigo-400 focus:bg-white rounded focus:outline-none ${
                                item.completed
                                  ? 'line-through text-slate-400'
                                  : 'text-slate-700'
                              }`}
                            />
                          </td>
                        )}
                        <td className="py-2 px-4">
                          <input
                            type="text"
                            value={item.owner}
                            readOnly={isFinalized}
                            onChange={(e) =>
                              handleActionItemChange(idx, {
                                owner: e.target.value,
                              })
                            }
                            placeholder="ผู้รับผิดชอบ"
                            className="w-full px-2 py-1 text-slate-700 bg-transparent border border-transparent hover:border-slate-200 focus:border-indigo-400 focus:bg-white rounded focus:outline-none"
                          />
                        </td>
                        <td className="py-2 px-4">
                          <input
                            type="text"
                            value={item.dueDate}
                            readOnly={isFinalized}
                            onChange={(e) =>
                              handleActionItemChange(idx, {
                                dueDate: e.target.value,
                              })
                            }
                            placeholder="TBD"
                            className="w-full px-2 py-1 text-slate-700 tabular-nums bg-transparent border border-transparent hover:border-slate-200 focus:border-indigo-400 focus:bg-white rounded focus:outline-none"
                          />
                        </td>
                        {!isFinalized && (
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleRemoveActionItem(idx)}
                              aria-label="ลบรายการงาน"
                              className="p-1 text-slate-400 hover:text-red-600 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : (
        /* Full Multilingual Verbatim Transcript Tab */
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-slate-900">
                บทถอดเสียงฉบับเต็ม (รองรับภาษาไทย / English / 日本語)
              </h2>
              <p className="text-xs text-slate-500">
                ข้อความต้นฉบับที่ถอดจากไฟล์เสียง สามารถแก้ไขและสั่งให้ AI สรุปรายงานใหม่ได้
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyTranscript}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap"
              >
                {copiedTranscript ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    คัดลอกแล้ว
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    คัดลอกบทถอดเสียง
                  </>
                )}
              </button>
              {!isFinalized && (
                <button
                  type="button"
                  onClick={handleResummarizeFromTranscript}
                  disabled={isResummarizing || !meeting.transcript.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {isResummarizing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  สรุปรายงานใหม่จากข้อความนี้
                </button>
              )}
            </div>
          </div>

          <textarea
            value={meeting.transcript}
            readOnly={isFinalized}
            onChange={(e) =>
              onChangeMeeting({ ...meeting, transcript: e.target.value })
            }
            rows={20}
            className="w-full p-4 font-mono text-sm text-slate-800 bg-slate-50 border border-slate-200 rounded-lg leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
          />
        </div>
      )}
    </div>
  );
};
