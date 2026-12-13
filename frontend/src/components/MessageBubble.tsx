import { speakerLabel, readableSpeakers } from "../lib/format";
import ReactMarkdown from "react-markdown";
import { User, Sparkles } from "lucide-react";
import type { Message } from "../lib/client";

export default function MessageBubble({ message, streaming, labels, timed, count=0 }: { count?:number; labels?: Record<string,string>; timed?: boolean; message: Message; streaming?: boolean }) {
  const isUser = message.role === "user";
  const content = readableSpeakers(timed ? injectTimestampLinks(message.content,labels) : message.content.replace(/\[фрагмент\s+(\d+)\](?!\()/gi,(raw,n)=>Number(n)>0&&Number(n)<=count?`[Фрагмент ${n}](#fragment=${n})`:raw),labels,true);

  return (
    <div className={`message-row ${isUser ? "from-user" : ""}`}>
      <div className="message-icon" aria-hidden="true">{isUser ? <User size={17} /> : <Sparkles size={17} />}</div>
      <div className="message-content">
        <span className="sr-only">{isUser ? "Вы" : "Ассистент"}</span>
        {isUser ? <p className="whitespace-pre-wrap break-words">{message.content}</p> : <div className="markdown-body">
          <ReactMarkdown
            disallowedElements={["img"]}
            components={{
              a: ({ href, children }) => {
                if(!timed && href && /^#fragment=\d+$/.test(href)){
                  const index=Number(href.slice(10))-1;
                  if(index>=0&&index<count)return <button type="button" className="time-link fragment-link" onClick={()=>window.dispatchEvent(new CustomEvent("audiochat:seek",{detail:{index}}))}>{children}</button>;
                }
                if (timed && href && /^#t=\d+(?::[0-5]\d){1,2}$/.test(href)) {
                  const timestamp = href.slice(3);
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        window.dispatchEvent(new CustomEvent("audiochat:seek", {
                          detail: { seconds: parseTimestamp(timestamp) },
                        }));
                      }}
                      title={`Слушать с ${timestamp}`} className="time-link"
                    >
                      {children}
                    </button>
                  );
                }
                return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
              },
            }}
          >
            {content}
          </ReactMarkdown>
        </div>}
        {streaming && !message.content.trim() && (
          <div className="thinking-dots" role="status" aria-label="Готовлю ответ">
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse [animation-delay:0.2s]" />
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse [animation-delay:0.4s]" />
          </div>
        )}
      </div>
    </div>
  );
}

function injectTimestampLinks(text: string, labels?: Record<string,string>): string {
  // Accept both [00:17 SPEAKER_01] and bare ranges. Leave existing Markdown links intact.
  return text.replace(/(?<![\d:/#=])(\[)?(\d{1,4}:[0-5]\d(?::[0-5]\d)?)(?:\s*[-–—]\s*(\d{1,4}:[0-5]\d(?::[0-5]\d)?))?(?:[ ,·|]+(SPEAKER_\d+))?(\])?(?![\d:]|\]\()/gi,
    (raw,open,start,end,id,close,offset) => {
      if (!!open !== !!close || (close && text[offset+raw.length]==="(")) return raw;
      const label = id ? " · "+speakerLabel(id.toUpperCase(),labels).replace(/[\\[\]*_`<>]/g,"\\$&") : "";
      return "["+start+(end?"–"+end:"")+label+"](#t="+start+")";
    });
}

function parseTimestamp(ts:string) {
  return ts.split(":").reduce((seconds,part)=>seconds*60+Number(part),0);
}
