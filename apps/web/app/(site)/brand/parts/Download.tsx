/** A link to one file: what it is called here, its format and how heavy it is. */
import { ArrowDownToLine } from "lucide-react";
import { brandFile, weight } from "../files";

/** The small one, for a row of formats under a picture. */
export function Chip({ path, label, of }: { path: string; label?: string; of: string }) {
  const file = brandFile(path);
  const name = label ?? file.format;
  return (
    <a className="br-chip" href={file.href} download aria-label={`Download ${of}, ${name}, ${weight(file.bytes)}`}>
      <ArrowDownToLine size={14} strokeWidth={2.2} aria-hidden="true" />
      {name}
    </a>
  );
}

/** Covers the whole tile it sits in; the tile shows the picture. */
export function Get({ path, of }: { path: string; of: string }) {
  const file = brandFile(path);
  return (
    <a className="br-get" href={file.href} download aria-label={`Download ${of}, ${file.format}, ${weight(file.bytes)}`}>
      <span>
        <ArrowDownToLine size={15} strokeWidth={2.2} aria-hidden="true" />
        {file.format}
      </span>
    </a>
  );
}
