/**
 * Stands in for the AI service in the browser tests. It has the same chat completions API, chooses elements
 * only from what it is told about the plan, and always answers the same.
 */
import { createServer } from "node:http";

const bedroom = ({ rooms }) => rooms.filter(({ name }) => /bed/i.test(name)).map(({ id }) => id);

/** Answers by words in the request. `numbers` holds the sizes that the Worker found in it. */
const ANSWERS = [
  [
    /bedroom doors/i,
    ({ plan }) => {
      const near = bedroom(plan);
      const doors = plan.openings.filter(({ kind, between }) => kind === "door" && between.some((id) => near.includes(id)));
      return { edits: [{ do: "openings", targets: doors.map(({ id }) => id), width: "n1" }], note: null };
    },
  ],
  [
    /furnished/i,
    ({ numbers }) => ({
      edits: [
        { do: "remove", targets: ["all_furniture_bed"] },
        { do: "heights", wall: "n1" },
        { do: "material", kinds: ["external_wall"], material: "Brick" },
        // Not in the plan, and a size that nobody asked for.
        { do: "remove", targets: ["w99"] },
        { do: "walls", targets: ["internal_walls"], thickness: Object.keys(numbers).length + 100 },
      ],
      note: "The kitchen stays as it is.",
    }),
  ],
  [/this/i, ({ plan }) => ({ edits: [{ do: "move", targets: plan.selected, direction: "right", distance: "n1" }], note: null })],
  [/thicker/i, () => ({ edits: [], note: "How thick should the external walls be?" })],
];

createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  const send = (status, value) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (request.method !== "POST") return send(200, { status: "ok" });
  if (request.headers.authorization !== "Bearer stand-in-key") return send(401, {});
  const input = JSON.parse(JSON.parse(body).messages[1].content);
  // Questions about layers and blocks: it never knows.
  if (Array.isArray(input)) return send(200, completion({ answers: [] }));
  const [, answer] = ANSWERS.find(([words]) => words.test(input.request)) ?? [];
  // Slow enough to cancel.
  if (/slowly/.test(input.request)) await new Promise((resolve) => setTimeout(resolve, 5000));
  return answer ? send(200, completion(answer(input))) : send(400, {});
}).listen(Number(process.argv[2]));

const completion = (content) => ({
  choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content) } }],
});
