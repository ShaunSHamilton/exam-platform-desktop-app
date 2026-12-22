import { memo, type ReactNode } from "react";

// Control labels are plain text, not Markdown. Only interpret the authoring tool's
// reading annotations and line breaks, leaving blanks and punctuation intact.
const annotation =
  /<ruby>([^<>]+)(?:<rp>\(<\/rp>)?<rt>([^<>]+)<\/rt>(?:<rp>\)<\/rp>)?<\/ruby>|<br\s*\/?>/gi;

export function plainText(text: string) {
  return text.replace(annotation, (_, base) => base ?? " ");
}

export const AnnotatedText = memo(function AnnotatedText({ children }: { children: string }) {
  const parts: ReactNode[] = [];
  let start = 0;
  for (const match of children.matchAll(annotation)) {
    const [markup, base, reading] = match;
    if (match.index > start) parts.push(children.slice(start, match.index));
    parts.push(
      base ? (
        <ruby key={match.index}>
          {base}
          <rt>{reading}</rt>
        </ruby>
      ) : (
        <br key={match.index} />
      ),
    );
    start = match.index + markup.length;
  }
  if (!start) return children;
  parts.push(children.slice(start));
  return parts;
});
