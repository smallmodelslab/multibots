import { Markdown } from "@/features/messages/Markdown";
import { decode } from "./bytes";
import { useFile, type ViewProps } from "./file";
import Text from "./Text";

// Past this, parsing would hold up the window, so the source is shown.
const limit = 300_000;

export default function MarkdownFile(props: ViewProps) {
  return props.file.size > limit ? (
    <Text {...props} />
  ) : (
    <MarkdownPage {...props} />
  );
}

function MarkdownPage(props: ViewProps) {
  const text = useFile(props, (bytes) => decode(bytes));
  if (text === null) return null;
  return (
    <div className="preview-scroll">
      <div className="preview-column preview-markdown">
        <Markdown text={text} />
      </div>
    </div>
  );
}
