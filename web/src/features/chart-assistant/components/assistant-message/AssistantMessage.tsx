import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link } from '../../../../shared/ui/index.ts';
import './assistant-message.css';

export function AssistantMessage({ text }: { text: string }) {
  return (
    <div className="assistant-message">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          img: () => null,
          a: ({ children: label, href }) => (
            <Link
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
              {label}
            </Link>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
