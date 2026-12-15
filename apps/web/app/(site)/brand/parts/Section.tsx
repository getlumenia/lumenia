/** One chapter of the page: its anchor, its title and one short paragraph, then whatever it shows. */
import type { ReactNode } from "react";
import { Reveal } from "../../../../components/site/Reveal";

export function Section({ id, title, lead, children }: { id: string; title: ReactNode; lead?: ReactNode; children: ReactNode }) {
  return (
    <section id={id} className="br-sec" aria-labelledby={`${id}-title`}>
      <header className="br-sec-head">
        <Reveal as="h2" id={`${id}-title`} className="br-h2" amount={0.4}>
          {title}
        </Reveal>
        {lead && <p className="br-lead">{lead}</p>}
      </header>
      {children}
    </section>
  );
}

/** A heading inside a chapter, with room for a control or a note on its right. */
export function Part({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="br-part">
      <div>
        <h3 className="br-h3">{title}</h3>
        {note && <p className="br-p">{note}</p>}
      </div>
      {children}
    </div>
  );
}
