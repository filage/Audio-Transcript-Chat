import ReactMarkdown from "react-markdown";
import { User, Sparkles } from "lucide-react";
import type { Message } from "../lib/client";

export default function MessageBubble({ message, streaming }: { message: Message; streaming?: boolean }) {
  const isUser = message.role === "user";
  const content = injectTimestampLinks(message.content || (streaming ? "…" : ""));

  return (
    <div className={`flex gap-3 ${isUser ? "flex-row-reverse" : ""}`}>
      <div
        className={`shrink-0 w-9 h-9 rounded-xl flex items-center justify-center ${
          isUser
            ? "bg-ink-700"
            : "bg-gradient-to-br from-accent to-accent-glow shadow-glow"
        }`}
      >
        {isUser ? <User className="w-4 h-4" /> : <Sparkles className="w-4 h-4 text-white" />}
      </div>
      <div
        className={`max-w-[80%] rounded-2xl px-4 py-3 ${
          isUser
            ? "bg-accent/20 border border-accent/30"
            : "glass border border-ink-700/60"
        }`}
      >
        <div className="markdown-body text-[15px] leading-relaxed">
          <ReactMarkdown
            components={{
              a: ({ href, children }) => {
                if (href?.startsWith("#t=")) {
                  const timestamp = href.slice(3);
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent("audiochat:seek", {
                          detail: { seconds: parseTimestamp(timestamp) },
                        }));
                      }}
                      className="inline-flex items-center rounded-md px-1.5 py-0.5 text-accent-light hover:bg-accent/10 hover:no-underline"
                    >
                      {children}
                    </button>
                  );
                }
                return <a href={href}>{children}</a>;
              },
            }}
          >
            {content}
          </ReactMarkdown>
        </div>
        {streaming && (
          <div className="mt-1 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse [animation-delay:0.2s]" />
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse [animation-delay:0.4s]" />
          </div>
        )}
      </div>
    </div>
  );
}

function injectTimestampLinks(text: string): string {
  return text.replace(/\[(\d{1,2}:\d{2})\]/g, "[$1](#t=$1)");
}

function parseTimestamp(ts: string): number {
  const m = /^(\d+):(\d+)$/.exec(ts.trim());
  if (!m) return Number(ts) || 0;
  return Number(m[1]) * 60 + Number(m[2]);
}
