import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { MeetingRecord } from '../types/meeting';

export type ExportLanguageMode = 'bilingual' | 'th' | 'en';

export interface WordExportOptions {
  mode: ExportLanguageMode;
  includeTranscript: boolean;
}

const FONT_PRIMARY = 'Tahoma';
const COLOR_NAVY = '1E293B';
const COLOR_INDIGO = '4338CA';
const COLOR_MUTED = '64748B';
const COLOR_BORDER = 'CBD5E1';
const COLOR_HEADER_BG = 'EEF2FF';
const COLOR_ALT_ROW = 'F8FAFC';

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function makeHeading(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 320, after: 120 },
    border: {
      bottom: {
        color: COLOR_BORDER,
        space: 4,
        style: BorderStyle.SINGLE,
        size: 6,
      },
    },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 26,
        color: COLOR_INDIGO,
        font: FONT_PRIMARY,
      }),
    ],
  });
}

function makeSubheading(text: string): Paragraph {
  return new Paragraph({
    spacing: { before: 200, after: 80 },
    children: [
      new TextRun({
        text,
        bold: true,
        size: 22,
        color: COLOR_NAVY,
        font: FONT_PRIMARY,
      }),
    ],
  });
}

function makeProseParagraphs(text: string): Paragraph[] {
  const lines = (text || '-')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l, idx, arr) => l !== '' || (idx > 0 && arr[idx - 1] !== ''));

  return lines.map((line) => {
    const isBullet = /^[-•*]\s+/.test(line);
    const cleanText = isBullet ? line.replace(/^[-•*]\s+/, '• ') : line;
    return new Paragraph({
      spacing: { after: 100, line: 300 },
      indent: isBullet ? { left: 320 } : undefined,
      children: [
        new TextRun({
          text: cleanText || ' ',
          size: 21,
          color: COLOR_NAVY,
          font: FONT_PRIMARY,
        }),
      ],
    });
  });
}

function makeBulletList(items: string[]): Paragraph[] {
  if (!items.length) {
    return [
      new Paragraph({
        spacing: { after: 100 },
        children: [
          new TextRun({
            text: '-',
            size: 21,
            color: COLOR_MUTED,
            font: FONT_PRIMARY,
          }),
        ],
      }),
    ];
  }
  return items.map(
    (item, index) =>
      new Paragraph({
        spacing: { after: 90, line: 280 },
        indent: { left: 320 },
        children: [
          new TextRun({
            text: `${index + 1}. ${item}`,
            size: 21,
            color: COLOR_NAVY,
            font: FONT_PRIMARY,
          }),
        ],
      })
  );
}

function makeMetaTable(meeting: MeetingRecord, mode: ExportLanguageMode): Table {
  const rows: Array<[string, string]> = [];
  if (mode === 'bilingual' || mode === 'th') {
    rows.push(['วันที่ประชุม / Date', meeting.meetingDate || '-']);
    rows.push(['ระยะเวลา / Duration', formatDuration(meeting.durationSeconds || 0)]);
    rows.push(['ภาษาในเสียง / Audio Languages', meeting.detectedLanguages || meeting.sourceLanguage]);
    rows.push(['ผู้เข้าร่วม / Participants', meeting.participants || '-']);
    rows.push([
      'สถานะเอกสาร / Status',
      meeting.status === 'finalized' ? 'ยืนยันแล้ว (Finalized)' : 'ฉบับร่าง (Draft)',
    ]);
  } else {
    rows.push(['Meeting Date', meeting.meetingDate || '-']);
    rows.push(['Duration', formatDuration(meeting.durationSeconds || 0)]);
    rows.push(['Audio Languages', meeting.detectedLanguages || meeting.sourceLanguage]);
    rows.push(['Participants', meeting.participants || '-']);
    rows.push(['Document Status', meeting.status === 'finalized' ? 'Finalized' : 'Draft']);
  }

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: rows.map(
      ([label, value], idx) =>
        new TableRow({
          children: [
            new TableCell({
              width: { size: 32, type: WidthType.PERCENTAGE },
              shading: {
                type: ShadingType.CLEAR,
                fill: COLOR_ALT_ROW,
              },
              borders: {
                top: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
                bottom: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
                left: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
                right: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
              },
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: label,
                      bold: true,
                      size: 19,
                      color: COLOR_NAVY,
                      font: FONT_PRIMARY,
                    }),
                  ],
                }),
              ],
            }),
            new TableCell({
              width: { size: 68, type: WidthType.PERCENTAGE },
              shading: idx % 2 === 1 ? { type: ShadingType.CLEAR, fill: 'FFFFFF' } : undefined,
              borders: {
                top: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
                bottom: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
                left: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
                right: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
              },
              margins: { top: 80, bottom: 80, left: 120, right: 120 },
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: value,
                      size: 19,
                      color: COLOR_NAVY,
                      font: FONT_PRIMARY,
                    }),
                  ],
                }),
              ],
            }),
          ],
        })
    ),
  });
}

function makeActionItemsTable(meeting: MeetingRecord, mode: ExportLanguageMode): Table | Paragraph {
  if (!meeting.actionItems || meeting.actionItems.length === 0) {
    return new Paragraph({
      spacing: { after: 120 },
      children: [
        new TextRun({
          text: mode === 'en' ? 'No action items recorded.' : 'ไม่มีรายการงานที่ต้องติดตามเพิ่มเติม',
          size: 20,
          color: COLOR_MUTED,
          font: FONT_PRIMARY,
        }),
      ],
    });
  }

  const headers =
    mode === 'bilingual'
      ? ['#', 'งานที่ต้องดำเนินการ (ไทย / English)', 'ผู้รับผิดชอบ / Owner', 'กำหนดส่ง / Due', 'สถานะ / Status']
      : mode === 'th'
        ? ['#', 'รายการงานที่ต้องดำเนินการ', 'ผู้รับผิดชอบ', 'กำหนดส่ง', 'สถานะ']
        : ['#', 'Action Item', 'Owner', 'Due Date', 'Status'];

  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map((headerText, colIdx) => {
      const widths = [7, 45, 20, 15, 13];
      return new TableCell({
        width: { size: widths[colIdx], type: WidthType.PERCENTAGE },
        shading: { type: ShadingType.CLEAR, fill: COLOR_HEADER_BG },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 6, color: COLOR_INDIGO },
          bottom: { style: BorderStyle.SINGLE, size: 6, color: COLOR_INDIGO },
          left: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
          right: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
        },
        margins: { top: 90, bottom: 90, left: 100, right: 100 },
        children: [
          new Paragraph({
            alignment: colIdx === 0 ? AlignmentType.CENTER : AlignmentType.LEFT,
            children: [
              new TextRun({
                text: headerText,
                bold: true,
                size: 18,
                color: COLOR_NAVY,
                font: FONT_PRIMARY,
              }),
            ],
          }),
        ],
      });
    }),
  });

  const bodyRows = meeting.actionItems.map((item, idx) => {
    const taskRuns: TextRun[] = [];
    if (mode === 'bilingual') {
      taskRuns.push(
        new TextRun({
          text: item.taskTh || '-',
          size: 19,
          color: COLOR_NAVY,
          font: FONT_PRIMARY,
        })
      );
      if (item.taskEn) {
        taskRuns.push(
          new TextRun({
            text: `\n${item.taskEn}`,
            break: 1,
            size: 18,
            color: COLOR_MUTED,
            font: FONT_PRIMARY,
          })
        );
      }
    } else if (mode === 'th') {
      taskRuns.push(
        new TextRun({
          text: item.taskTh || item.taskEn || '-',
          size: 19,
          color: COLOR_NAVY,
          font: FONT_PRIMARY,
        })
      );
    } else {
      taskRuns.push(
        new TextRun({
          text: item.taskEn || item.taskTh || '-',
          size: 19,
          color: COLOR_NAVY,
          font: FONT_PRIMARY,
        })
      );
    }

    const statusLabel =
      mode === 'en'
        ? item.completed
          ? 'Completed'
          : 'Pending'
        : item.completed
          ? 'เสร็จสิ้น'
          : 'รอดำเนินการ';

    const cells = [
      [new TextRun({ text: String(idx + 1), size: 19, color: COLOR_MUTED, font: FONT_PRIMARY })],
      taskRuns,
      [new TextRun({ text: item.owner || '-', size: 19, color: COLOR_NAVY, font: FONT_PRIMARY })],
      [new TextRun({ text: item.dueDate || '-', size: 19, color: COLOR_NAVY, font: FONT_PRIMARY })],
      [
        new TextRun({
          text: statusLabel,
          size: 18,
          bold: item.completed,
          color: item.completed ? '15803D' : COLOR_MUTED,
          font: FONT_PRIMARY,
        }),
      ],
    ];

    const widths = [7, 45, 20, 15, 13];
    return new TableRow({
      children: cells.map(
        (runs, colIdx) =>
          new TableCell({
            width: { size: widths[colIdx], type: WidthType.PERCENTAGE },
            shading: idx % 2 === 1 ? { type: ShadingType.CLEAR, fill: COLOR_ALT_ROW } : undefined,
            borders: {
              top: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
              bottom: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
              left: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
              right: { style: BorderStyle.SINGLE, size: 4, color: COLOR_BORDER },
            },
            margins: { top: 80, bottom: 80, left: 100, right: 100 },
            children: [
              new Paragraph({
                alignment: colIdx === 0 ? AlignmentType.CENTER : AlignmentType.LEFT,
                children: runs,
              }),
            ],
          })
      ),
    });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [headerRow, ...bodyRows],
  });
}

export async function exportMeetingToWord(
  meeting: MeetingRecord,
  options: WordExportOptions
): Promise<void> {
  const { mode, includeTranscript } = options;
  const children: Array<Paragraph | Table> = [];

  // Document Header
  if (mode === 'bilingual' || mode === 'th') {
    children.push(
      new Paragraph({
        spacing: { after: 60 },
        children: [
          new TextRun({
            text: mode === 'bilingual' ? 'รายงานการประชุม / MEETING MINUTES' : 'รายงานการประชุม',
            bold: true,
            size: 20,
            color: COLOR_INDIGO,
            font: FONT_PRIMARY,
          }),
        ],
      })
    );
    children.push(
      new Paragraph({
        spacing: { after: mode === 'bilingual' ? 60 : 200 },
        children: [
          new TextRun({
            text: meeting.titleTh || 'บันทึกการประชุม',
            bold: true,
            size: 34,
            color: COLOR_NAVY,
            font: FONT_PRIMARY,
          }),
        ],
      })
    );
  }

  if (mode === 'bilingual' || mode === 'en') {
    if (mode === 'en') {
      children.push(
        new Paragraph({
          spacing: { after: 60 },
          children: [
            new TextRun({
              text: 'MEETING MINUTES',
              bold: true,
              size: 20,
              color: COLOR_INDIGO,
              font: FONT_PRIMARY,
            }),
          ],
        })
      );
    }
    children.push(
      new Paragraph({
        spacing: { after: 200 },
        children: [
          new TextRun({
            text: meeting.titleEn || 'Meeting Minutes',
            bold: mode === 'en',
            size: mode === 'en' ? 34 : 26,
            color: mode === 'en' ? COLOR_NAVY : COLOR_MUTED,
            font: FONT_PRIMARY,
          }),
        ],
      })
    );
  }

  children.push(makeMetaTable(meeting, mode));

  // Executive Summary & Discussion
  if (mode === 'bilingual' || mode === 'th') {
    children.push(makeHeading('สรุปเนื้อหาการประชุม (ภาษาไทย)'));
    children.push(...makeProseParagraphs(meeting.summaryTh));
  }

  if (mode === 'bilingual' || mode === 'en') {
    children.push(makeHeading('Meeting Summary (English)'));
    children.push(...makeProseParagraphs(meeting.summaryEn));
  }

  // Key Decisions
  if (mode === 'bilingual') {
    children.push(makeHeading('มติที่ประชุมที่สำคัญ / Key Decisions'));
    children.push(makeSubheading('ภาษาไทย (Thai)'));
    children.push(...makeBulletList(meeting.keyDecisionsTh || []));
    children.push(makeSubheading('English'));
    children.push(...makeBulletList(meeting.keyDecisionsEn || []));
  } else if (mode === 'th') {
    children.push(makeHeading('มติที่ประชุมที่สำคัญ'));
    children.push(...makeBulletList(meeting.keyDecisionsTh || []));
  } else {
    children.push(makeHeading('Key Decisions'));
    children.push(...makeBulletList(meeting.keyDecisionsEn || []));
  }

  // Action Items Table
  children.push(
    makeHeading(
      mode === 'bilingual'
        ? 'รายการงานที่ต้องติดตาม / Action Items'
        : mode === 'th'
          ? 'รายการงานที่ต้องติดตาม'
          : 'Action Items'
    )
  );
  children.push(makeActionItemsTable(meeting, mode));

  // Optional Full Multilingual Transcript
  if (includeTranscript && meeting.transcript?.trim()) {
    children.push(
      makeHeading(
        mode === 'en'
          ? 'Verbatim Transcript (Original Languages)'
          : 'บทถอดเสียงการประชุมฉบับเต็ม (ภาษาต้นฉบับ TH / EN / JA)'
      )
    );
    children.push(...makeProseParagraphs(meeting.transcript));
  }

  const doc = new Document({
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1080,
              bottom: 1080,
              left: 1140,
              right: 1140,
            },
          },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const safeSlug = (meeting.titleEn || meeting.titleTh || 'meeting-minutes')
    .replace(/[^a-zA-Z0-9\u0E00-\u0E7F_-]+/g, '_')
    .slice(0, 60);
  const suffix = mode === 'bilingual' ? 'TH_EN' : mode.toUpperCase();
  const fileName = `${safeSlug}_${meeting.meetingDate || 'minutes'}_${suffix}.docx`;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
