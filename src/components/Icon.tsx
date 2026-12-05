const sources = import.meta.glob<string>("/design/icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

const icons: Record<string, string> = {};
for (const [path, svg] of Object.entries(sources)) {
  const name = path.slice(path.lastIndexOf("/") + 1, -".svg".length);
  icons[name] = svg;
}

export type IconName =
  | "align-left"
  | "arrow-down"
  | "arrow-left"
  | "arrow-right"
  | "braces"
  | "camera"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "close"
  | "cursor"
  | "database"
  | "download"
  | "export"
  | "feather"
  | "file"
  | "file-text"
  | "gem"
  | "hash"
  | "help"
  | "images"
  | "minus"
  | "pen-tool"
  | "pencil"
  | "plus"
  | "presentation"
  | "print"
  | "shield-check"
  | "type";

interface IconProps {
  name: IconName;
  className?: string;
}

/**
 * Renders an SVG from design/icons inline so it inherits `currentColor`.
 * Size it with CSS (width/height on the wrapper); default is 1em.
 * Always decorative: label the surrounding button, not the icon.
 */
export function Icon({ name, className }: IconProps) {
  return (
    <span
      className={className ? `icon ${className}` : "icon"}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: icons[name] ?? "" }}
    />
  );
}
