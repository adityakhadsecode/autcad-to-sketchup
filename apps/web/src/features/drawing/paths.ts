/** Converts entities to canvas paths, relative to an origin. */
import type { Entity, Point } from "@planform/shared";
import { entityArc, polylineSegments, ringArea } from "./geometry";

export type PathSink = Pick<
  CanvasPath,
  "moveTo" | "lineTo" | "arc" | "ellipse" | "closePath"
>;

/**
 * Canvas stores path coordinates as 32-bit floats, which is about seven digits. Drawings placed at survey
 * coordinates need more, so the origin is subtracted in 64-bit before anything reaches the canvas.
 */
export function tracePath(sink: PathSink, entity: Entity, [ox, oy]: Point): void {
  const chain = (points: readonly Point[], close: boolean) => {
    points.forEach(([x, y], index) =>
      index ? sink.lineTo(x - ox, y - oy) : sink.moveTo(x - ox, y - oy),
    );
    if (close) sink.closePath();
  };

  switch (entity.type) {
    case "line":
      chain([entity.start, entity.end], false);
      break;
    case "polyline":
      if (!entity.bulges) {
        chain(entity.coordinates, entity.closed);
        break;
      }
      sink.moveTo(entity.coordinates[0]![0] - ox, entity.coordinates[0]![1] - oy);
      for (const { to, arc } of polylineSegments(entity)) {
        if (arc) {
          sink.arc(
            arc.center[0] - ox,
            arc.center[1] - oy,
            arc.radius,
            arc.start,
            arc.start + arc.sweep,
            arc.sweep < 0,
          );
        } else {
          sink.lineTo(to[0] - ox, to[1] - oy);
        }
      }
      if (entity.closed) sink.closePath();
      break;
    case "arc": {
      const { center, radius, start, sweep } = entityArc(entity);
      sink.moveTo(center[0] - ox + radius * Math.cos(start), center[1] - oy + radius * Math.sin(start));
      sink.arc(center[0] - ox, center[1] - oy, radius, start, start + sweep, false);
      break;
    }
    case "circle": {
      const { center, radius } = entity;
      sink.moveTo(center[0] - ox + radius, center[1] - oy);
      sink.arc(center[0] - ox, center[1] - oy, radius, 0, 2 * Math.PI, false);
      break;
    }
    case "ellipse": {
      const { center, major_axis: axis, ratio, start_param: start, end_param: end } = entity;
      const major = Math.hypot(...axis);
      const [cos, sin] = [Math.cos(start), Math.sin(start) * ratio];
      sink.moveTo(
        center[0] - ox + axis[0] * cos - axis[1] * sin,
        center[1] - oy + axis[1] * cos + axis[0] * sin,
      );
      sink.ellipse(
        center[0] - ox,
        center[1] - oy,
        major,
        major * ratio,
        Math.atan2(axis[1], axis[0]),
        start,
        end > start ? end : end + 2 * Math.PI,
        false,
      );
      break;
    }
    case "spline":
      chain(entity.coordinates, entity.closed);
      break;
    case "solid":
      // Same direction for all, so that overlapping solids in one path do not cancel each other out.
      chain(
        ringArea(entity.coordinates) < 0 ? [...entity.coordinates].reverse() : entity.coordinates,
        true,
      );
      break;
    case "hatch":
      for (const loop of entity.loops) chain(loop, true);
      break;
    // Text and points are drawn at a fixed screen size or with fonts; containers through their contents.
    case "text":
    case "point":
    case "insert":
    case "dimension":
      break;
  }
}
