import type { DrawingIR, Project, Unit } from "@planform/shared";
import { DownloadLink } from "@/components/button";
import { Icon } from "@/components/icons";
import { irDownloadUrl, sourceUrl } from "@/lib/api";
import { formatBytes, formatDate, formatLength, formatNumber } from "@/lib/format";
import { Properties, Section } from "./section";

export function DrawingInfo({ project, ir, unit }: { project: Project; ir: DrawingIR; unit: Unit | null }) {
  const { drawing } = project;
  if (!drawing) return null;
  const { extents, source, stats } = ir;
  const skipped = Object.entries(stats.skipped);
  return (
    <Section title="File">
      <Properties
        entries={[
          ["Name", drawing.filename],
          ["Format", `DXF, ${source.release}${source.recovered ? " (repaired)" : ""}`],
          ["File size", formatBytes(drawing.size_bytes)],
          ["Uploaded", formatDate(drawing.uploaded_at)],
          ["Drawing width", extents && formatLength(extents.max[0] - extents.min[0], unit)],
          ["Drawing height", extents && formatLength(extents.max[1] - extents.min[1], unit)],
          ["Objects", formatNumber(ir.entities.length)],
          ["Not shown", skipped.map(([type, count]) => `${formatNumber(count)} ${type}`).join(", ")],
        ]}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <DownloadLink size="sm" href={irDownloadUrl(project.id)}>
          <Icon name="download" /> Parsed data (JSON)
        </DownloadLink>
        <DownloadLink size="sm" href={sourceUrl(project.id)}>
          <Icon name="download" /> Original DXF
        </DownloadLink>
      </div>
    </Section>
  );
}
