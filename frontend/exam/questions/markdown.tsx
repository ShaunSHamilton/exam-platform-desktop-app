import { memo } from "react";
import Markdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";

// The sanitizer's default tags include ruby, rt and rp. Keep only the attributes
// needed for Markdown formatting; exam content cannot load media or navigate.
const schema = {
  attributes: { img: ["alt"], input: ["checked"], ol: ["start"], th: ["align"], td: ["align"] },
};

export const QuestionMarkdown = memo(function QuestionMarkdown({
  children,
  prompt = false,
}: {
  children: string;
  prompt?: boolean;
}) {
  return (
    <div className="question-markdown" dir="auto">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, schema]]}
        components={{
          a: ({ children }) => <>{children}</>,
          img: ({ alt }) => <>{alt}</>,
          p: ({ node, children }) =>
            prompt && node?.position?.start.line === 1 ? <h1>{children}</h1> : <p>{children}</p>,
        }}
      >
        {children}
      </Markdown>
    </div>
  );
});
