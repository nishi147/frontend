"use client";

import React, { useEffect, useMemo } from 'react';
import { Lightbulb, Sparkles, CheckCircle2, Quote } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export interface TocItem {
  id: string;
  text: string;
  level: number;
}

interface Block {
  type: 'h2' | 'h3' | 'paragraph' | 'ul' | 'ol' | 'callout' | 'quote' | 'code' | 'table';
  id?: string;
  text?: string;
  items?: string[];
  calloutType?: 'tip' | 'takeaway' | 'note' | 'fact';
  title?: string;
  language?: string;
}

interface ArticleContentRendererProps {
  content: string;
  onHeadingsExtracted?: (headings: TocItem[]) => void;
}

// Utility to generate a clean slug ID for headings
const slugify = (text: string): string => {
  return text
    .toLowerCase()
    .replace(/[^\w ]+/g, '')
    .trim()
    .replace(/ +/g, '-');
};

// Convert HTML-formatted blog content into clean Markdown/text lines if HTML tags are present
function normalizeHtmlIfPresent(raw: string): string {
  if (!/<(p|h[1-6]|ul|ol|li|br|div|blockquote)\b/i.test(raw)) {
    return raw;
  }

  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n\n## $1\n\n')
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
    .replace(/<h[3-6][^>]*>([\s\S]*?)<\/h[3-6]>/gi, '\n\n### $1\n\n')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1\n')
    .replace(/<\/(p|div|blockquote|ul|ol)>/gi, '\n\n')
    .replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*')
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, '`$1`')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

// Normalize inline unicode bullets (•) onto separate lines and prevent prose from sticking to short bullets
function preprocessBulletLines(text: string): string {
  const lines = text.split('\n');
  const normalized: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line.includes('•')) {
      normalized.push(line);
      continue;
    }

    // Split any inline bullet points onto their own lines
    const parts = line.split('•');
    parts.forEach((part, index) => {
      const trimmedPart = part.trim();
      if (!trimmedPart) return;

      if (index === 0 && !line.trimStart().startsWith('•')) {
        // Text preceding the first inline bullet (e.g. "Curricula include:")
        normalized.push(trimmedPart);
      } else {
        // Rescue cases where a short acronym/label bullet is directly followed by prose with no newline
        // e.g. "• AP This allows families to explore..."
        const stuckProseMatch = trimmedPart.match(
          /^([A-Z0-9-]{1,12})\s+((?:This|These|It|They|The|Ruzann|Parents|Students|However|When|With|For|In|Before|After|Every|Finding)\b.{40,})$/
        );
        if (stuckProseMatch) {
          normalized.push(`• ${stuckProseMatch[1]}`);
          normalized.push(stuckProseMatch[2]);
        } else {
          normalized.push(`• ${trimmedPart}`);
        }
      }
    });
  }

  return normalized.join('\n');
}

// Detect Title Case phrases (e.g., "Individualized Lesson Plans", "Progress Tracking")
function isTitleCaseHeading(str: string): boolean {
  if (str.length < 4 || str.length > 85) return false;
  if (/[.!,;]$/.test(str)) return false;
  if (/\.\s/.test(str)) return false;

  const words = str.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 12) return false;

  const significantWords = words.filter((w) => w.replace(/[^a-zA-Z]/g, '').length >= 4);
  if (significantWords.length === 0) {
    return words.every((w) => /^[A-Z0-9]/.test(w));
  }

  const capitalizedCount = significantWords.filter((w) => /^[A-Z]/.test(w)).length;
  return capitalizedCount / significantWords.length >= 0.7 && /^[A-Z]/.test(words[0]);
}

// Detect major section headings in plain text
function isMajorPlainHeading(str: string): boolean {
  if (str.length < 4 || str.length > 100) return false;
  if (/\.\s/.test(str)) return false;

  if (/^(conclusion|introduction|summary|overview|final thoughts)\s*:/i.test(str)) {
    return true;
  }

  if (
    /^(what|why|how|getting started|step \d+|benefits of|advantages of|tips for|guide to|choosing the)\b/i.test(str) &&
    !str.endsWith('.') &&
    str.length <= 95
  ) {
    return true;
  }

  return isTitleCaseHeading(str);
}

// Detect concise standalone question subheadings (e.g., "Does the tutor understand my child's curriculum?")
function isQuestionSubheading(str: string): boolean {
  if (str.length < 10 || str.length > 105) return false;
  if (!str.endsWith('?')) return false;
  if (/[.!]\s/.test(str)) return false;
  return /^[A-Z]/.test(str);
}

// Split completely unformatted single-block text on embedded headings/questions
function splitUnstructuredText(text: string): string[] {
  const result: string[] = [];

  const headingRegex =
    /(?:^|\.\s+|\?\s+|\!\s+|:\s+)(Conclusion:[^.!?]+|Introduction:[^.!?]+|Summary:[^.!?]+|What [^.!?]+\?|Why [^.!?]+\?|How [^.!?]+\?|Does [^.!?]+\?|Can [^.!?]+\?|Is [^.!?]+\?|Are [^.!?]+\?|Should [^.!?]+\?|Key Takeaways?:|Tip:|Pro Tip:)/gi;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = headingRegex.exec(text)) !== null) {
    const fullMatch = match[0];
    const headingText = match[1].trim();
    const delimiterOffset = fullMatch.indexOf(headingText);
    const matchStart = match.index + delimiterOffset;

    if (matchStart > lastIndex) {
      const priorText = text.substring(lastIndex, matchStart).trim();
      if (priorText) result.push(priorText);
    }

    result.push(headingText);
    lastIndex = match.index + fullMatch.length;
  }

  if (lastIndex < text.length) {
    const remaining = text.substring(lastIndex).trim();
    if (remaining) result.push(remaining);
  }

  return result.length > 0 ? result : [text];
}

// Split very long paragraphs into short 2-3 sentence chunks for effortless mobile reading
function splitLongParagraph(text: string): string[] {
  if (text.length <= 260) return [text];

  const sentences = text.match(/[^.!?]+[.!?]+(?:\s+|$)/g);
  if (!sentences || sentences.length <= 2) return [text];

  const paragraphs: string[] = [];
  let currentGroup = '';
  let sentenceCount = 0;

  sentences.forEach((sentence) => {
    currentGroup += sentence;
    sentenceCount += 1;
    if (currentGroup.length >= 210 || sentenceCount >= 3) {
      paragraphs.push(currentGroup.trim());
      currentGroup = '';
      sentenceCount = 0;
    }
  });

  if (currentGroup.trim()) {
    paragraphs.push(currentGroup.trim());
  }

  return paragraphs.length > 0 ? paragraphs : [text];
}

const isBulletLine = (line: string) => /^(?:•|[\-\*]\s+)/.test(line);
const isNumberedLine = (line: string) => /^\d+\.\s+/.test(line);
const isMarkdownHeading = (line: string) => /^#{1,4}\s+/.test(line);
const isTableLine = (line: string) => /^\|.*\|$/.test(line.trim());

// Heuristic parser for Markdown, HTML, and plain-text articles
export const parseContentToBlocks = (rawContent: string): { blocks: Block[]; headings: TocItem[] } => {
  if (!rawContent || !rawContent.trim()) {
    return { blocks: [], headings: [] };
  }

  const headings: TocItem[] = [];
  const blocks: Block[] = [];

  const normalizedHtml = normalizeHtmlIfPresent(rawContent);
  const cleanContent = preprocessBulletLines(normalizedHtml.replace(/\r\n?/g, '\n').trim());

  const lines = cleanContent.split('\n');
  let i = 0;

  const addHeading = (level: 2 | 3, rawTitle: string) => {
    const titleText = rawTitle.replace(/\*+/g, '').replace(/:$/, '').trim();
    if (!titleText) return;
    const id = slugify(titleText);
    headings.push({ id, text: titleText, level });
    blocks.push({ type: level === 2 ? 'h2' : 'h3', id, text: titleText });
  };

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Fenced Code Blocks (```)
    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing ```
      blocks.push({ type: 'code', language, text: codeLines.join('\n') });
      continue;
    }

    // 2. Markdown Tables (| ... |)
    if (isTableLine(trimmed) && i + 1 < lines.length && isTableLine(lines[i + 1].trim())) {
      const tableLines: string[] = [];
      while (i < lines.length && isTableLine(lines[i].trim())) {
        tableLines.push(lines[i].trim());
        i += 1;
      }
      blocks.push({ type: 'table', text: tableLines.join('\n') });
      continue;
    }

    // 3. Markdown Headings (#, ##, ###, ####)
    if (trimmed.startsWith('#### ')) {
      addHeading(3, trimmed.replace(/^####\s+/, ''));
      i += 1;
      continue;
    }
    if (trimmed.startsWith('### ')) {
      addHeading(3, trimmed.replace(/^###\s+/, ''));
      i += 1;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      addHeading(2, trimmed.replace(/^##\s+/, ''));
      i += 1;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      addHeading(2, trimmed.replace(/^#\s+/, ''));
      i += 1;
      continue;
    }

    // 4. Blockquotes (> ...)
    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('> ')) {
        quoteLines.push(lines[i].trim().replace(/^>\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', text: quoteLines.join(' ') });
      continue;
    }

    // 5. Bullet Lists (•, -, *)
    if (isBulletLine(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && isBulletLine(lines[i].trim())) {
        const itemText = lines[i]
          .trim()
          .replace(/^(?:•|[\-\*])\s*/, '')
          .trim();
        if (itemText) items.push(itemText);
        i += 1;
      }
      if (items.length > 0) {
        blocks.push({ type: 'ul', items });
      }
      continue;
    }

    // 6. Numbered Lists (1. ...)
    if (isNumberedLine(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && isNumberedLine(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^\d+\.\s+/, '').trim();
        if (itemText) items.push(itemText);
        i += 1;
      }
      if (items.length > 0) {
        blocks.push({ type: 'ol', items });
      }
      continue;
    }

    // 7. Callouts (Tip:, Pro Tip:, Key Takeaway:, Note:, Fun Fact:, Did You Know?)
    const calloutMatch = trimmed.match(
      /^(Tip|Pro Tip|Key Takeaways?|Note|Fun Fact|Did You Know\?)\s*[:\-–]?\s*(.*)$/i
    );
    if (calloutMatch && (trimmed.includes(':') || trimmed.includes('?') || trimmed.includes('-'))) {
      const keyword = calloutMatch[1].toLowerCase();
      let bodyText = calloutMatch[2].trim();
      let cType: 'tip' | 'takeaway' | 'note' | 'fact' = 'tip';
      if (keyword.includes('takeaway')) cType = 'takeaway';
      else if (keyword.includes('fact') || keyword.includes('know')) cType = 'fact';
      else if (keyword.includes('note')) cType = 'note';

      // If the line was only the label (e.g. "Key Takeaways:"), grab the next non-empty line if it's plain prose
      if (!bodyText && i + 1 < lines.length) {
        const nextTrimmed = lines[i + 1].trim();
        if (nextTrimmed && !isBulletLine(nextTrimmed) && !isMarkdownHeading(nextTrimmed)) {
          bodyText = nextTrimmed;
          i += 1;
        }
      }

      if (bodyText) {
        blocks.push({
          type: 'callout',
          calloutType: cType,
          title: calloutMatch[1].toUpperCase(),
          text: bodyText,
        });
        i += 1;
        continue;
      }
    }

    // 8. Standalone Plain Headings & Sub-Questions
    if (isMajorPlainHeading(trimmed)) {
      addHeading(2, trimmed);
      i += 1;
      continue;
    }

    if (isQuestionSubheading(trimmed)) {
      addHeading(3, trimmed);
      i += 1;
      continue;
    }

    // Short label ending with ":" (e.g. "Common examples:") -> H3
    if (trimmed.endsWith(':') && trimmed.length <= 50 && !/[.,]/.test(trimmed)) {
      addHeading(3, trimmed);
      i += 1;
      continue;
    }

    // 9. Prose Paragraph (merge only hard-wrapped mid-sentence lines, never separate paragraphs)
    let paragraphText = trimmed;
    while (i + 1 < lines.length) {
      const nextTrimmed = lines[i + 1].trim();
      if (
        !nextTrimmed ||
        isBulletLine(nextTrimmed) ||
        isNumberedLine(nextTrimmed) ||
        isMarkdownHeading(nextTrimmed) ||
        nextTrimmed.startsWith('> ') ||
        nextTrimmed.startsWith('```') ||
        isMajorPlainHeading(nextTrimmed) ||
        isQuestionSubheading(nextTrimmed)
      ) {
        break;
      }

      // Only join if current line looks hard-wrapped mid-sentence (long line without sentence punctuation, next starts lowercase)
      const endsWithPunctuation = /[.!?:)"'”’]$/.test(paragraphText);
      const nextStartsLowercase = /^[a-z]/.test(nextTrimmed);
      if (!endsWithPunctuation && paragraphText.length > 55 && nextStartsLowercase) {
        paragraphText = `${paragraphText} ${nextTrimmed}`;
        i += 1;
      } else {
        break;
      }
    }

    // If a single line is still a huge unstructured blob, split embedded headings & long chunks
    const subChunks =
      paragraphText.length > 350 ? splitUnstructuredText(paragraphText) : [paragraphText];

    subChunks.forEach((chunk) => {
      const cleanChunk = chunk.trim();
      if (!cleanChunk) return;

      if (isMajorPlainHeading(cleanChunk)) {
        addHeading(2, cleanChunk);
      } else if (isQuestionSubheading(cleanChunk)) {
        addHeading(3, cleanChunk);
      } else {
        splitLongParagraph(cleanChunk).forEach((p) => {
          blocks.push({ type: 'paragraph', text: p });
        });
      }
    });

    i += 1;
  }

  return { blocks, headings };
};

// Rich text renderer for inline bold (**text**), italic (*text*), code (`code`), or links
const FormattedText: React.FC<{ text: string }> = ({ text }) => {
  if (!text) return null;

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        p: ({ ...props }) => <span {...props} />,
        a: ({ ...props }) => (
          <a
            {...props}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary-600 font-bold underline underline-offset-2 hover:text-primary-700 transition-colors break-words"
          />
        ),
        strong: ({ ...props }) => <strong className="font-extrabold text-slate-900" {...props} />,
        em: ({ ...props }) => <em className="italic text-slate-800" {...props} />,
        code: ({ ...props }) => (
          <code className="px-1.5 py-0.5 bg-slate-100 text-primary-700 font-mono text-[0.85em] rounded break-words" {...props} />
        ),
      }}
    >
      {text}
    </ReactMarkdown>
  );
};

export const ArticleContentRenderer: React.FC<ArticleContentRendererProps> = ({
  content,
  onHeadingsExtracted,
}) => {
  const { blocks, headings } = useMemo(() => parseContentToBlocks(content), [content]);

  useEffect(() => {
    if (onHeadingsExtracted) {
      onHeadingsExtracted(headings);
    }
  }, [headings, onHeadingsExtracted]);

  if (!blocks || blocks.length === 0) {
    return <p className="text-slate-500 italic">No article content available.</p>;
  }

  return (
    <article className="blog-article-content text-slate-800 font-sans w-full min-w-0 break-words [overflow-wrap:anywhere]">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'h2':
            return (
              <h2
                key={idx}
                id={block.id}
                className="scroll-mt-24 sm:scroll-mt-32 text-[21px] sm:text-[28px] font-black text-slate-900 leading-[1.3] tracking-tight mt-8 sm:mt-11 mb-3 sm:mb-4 pt-5 sm:pt-6 border-t border-slate-200/70 first:border-t-0 first:pt-0 first:mt-0"
              >
                {block.text}
              </h2>
            );

          case 'h3':
            return (
              <h3
                key={idx}
                id={block.id}
                className="scroll-mt-24 sm:scroll-mt-32 text-[17px] sm:text-[21px] font-extrabold text-slate-900 leading-[1.35] tracking-tight mt-6 sm:mt-7 mb-2 sm:mb-3"
              >
                {block.text}
              </h3>
            );

          case 'paragraph':
            return (
              <p
                key={idx}
                className="text-[15.5px] sm:text-[17.5px] text-slate-700 font-normal leading-[1.75] sm:leading-[1.82] mb-4 sm:mb-5"
              >
                <FormattedText text={block.text || ''} />
              </p>
            );

          case 'ul':
            return (
              <ul
                key={idx}
                className="my-4 sm:my-5 bg-white/90 rounded-2xl border border-slate-200/70 p-4 sm:p-5 space-y-2.5 sm:space-y-3 shadow-sm"
              >
                {block.items?.map((item, itemIdx) => (
                  <li
                    key={itemIdx}
                    className="flex items-start gap-3 text-[15px] sm:text-[17px] text-slate-700 leading-[1.65]"
                  >
                    <span className="w-2 h-2 rounded-full bg-primary-500 mt-[9px] flex-shrink-0" />
                    <span className="min-w-0 flex-1">
                      <FormattedText text={item} />
                    </span>
                  </li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol
                key={idx}
                className="my-4 sm:my-5 bg-white/90 rounded-2xl border border-slate-200/70 p-4 sm:p-5 space-y-3 shadow-sm"
              >
                {block.items?.map((item, itemIdx) => (
                  <li
                    key={itemIdx}
                    className="flex items-start gap-3 text-[15px] sm:text-[17px] text-slate-700 leading-[1.65]"
                  >
                    <span className="w-6 h-6 rounded-full bg-primary-100 text-primary-700 font-extrabold text-xs flex items-center justify-center flex-shrink-0 mt-0.5">
                      {itemIdx + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <FormattedText text={item} />
                    </span>
                  </li>
                ))}
              </ol>
            );

          case 'callout':
            return (
              <div
                key={idx}
                className={`my-6 sm:my-7 p-4 sm:p-6 rounded-2xl border-l-4 shadow-sm flex items-start gap-3 sm:gap-4 ${
                  block.calloutType === 'takeaway'
                    ? 'bg-emerald-50/90 border-emerald-500 text-emerald-950'
                    : block.calloutType === 'fact'
                    ? 'bg-indigo-50/90 border-indigo-500 text-indigo-950'
                    : 'bg-amber-50/90 border-amber-500 text-amber-950'
                }`}
              >
                <div className="p-2 sm:p-2.5 rounded-xl bg-white shadow-sm flex-shrink-0 mt-0.5">
                  {block.calloutType === 'takeaway' ? (
                    <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-600" />
                  ) : block.calloutType === 'fact' ? (
                    <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-indigo-600" />
                  ) : (
                    <Lightbulb className="w-4 h-4 sm:w-5 sm:h-5 text-amber-600" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  {block.title && (
                    <span className="block text-[11px] font-black uppercase tracking-widest opacity-75 mb-1">
                      {block.title}
                    </span>
                  )}
                  <p className="text-[14.5px] sm:text-[16.5px] font-medium leading-relaxed">
                    <FormattedText text={block.text || ''} />
                  </p>
                </div>
              </div>
            );

          case 'quote':
            return (
              <blockquote
                key={idx}
                className="my-6 sm:my-7 p-5 sm:p-7 rounded-2xl bg-primary-50/70 border-l-4 border-primary-500 text-slate-800 italic text-[16px] sm:text-lg font-medium leading-relaxed relative"
              >
                <Quote className="absolute top-3 right-3 sm:top-4 sm:right-4 w-7 h-7 sm:w-9 sm:h-9 text-primary-200 pointer-events-none" />
                <p className="relative z-10 pr-6">&ldquo;{block.text}&rdquo;</p>
              </blockquote>
            );

          case 'code':
            return (
              <pre
                key={idx}
                className="my-5 sm:my-6 p-4 sm:p-5 rounded-2xl bg-slate-900 text-slate-100 text-xs sm:text-sm font-mono overflow-x-auto max-w-full leading-relaxed"
              >
                <code>{block.text}</code>
              </pre>
            );

          case 'table':
            return (
              <div
                key={idx}
                className="my-5 sm:my-6 w-full overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm"
              >
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    table: ({ ...props }) => (
                      <table className="w-full text-left border-collapse text-xs sm:text-sm" {...props} />
                    ),
                    thead: ({ ...props }) => (
                      <thead className="bg-slate-50 border-b border-slate-200" {...props} />
                    ),
                    th: ({ ...props }) => (
                      <th className="px-3 sm:px-4 py-2.5 sm:py-3 font-extrabold text-slate-800 whitespace-nowrap" {...props} />
                    ),
                    td: ({ ...props }) => (
                      <td className="px-3 sm:px-4 py-2.5 sm:py-3 border-t border-slate-100 text-slate-700" {...props} />
                    ),
                  }}
                >
                  {block.text || ''}
                </ReactMarkdown>
              </div>
            );

          default:
            return null;
        }
      })}
    </article>
  );
};
