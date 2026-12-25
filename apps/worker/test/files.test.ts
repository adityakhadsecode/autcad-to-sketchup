import { describe } from "vitest";
import { describeFileStore } from "./file-store";
import { env } from "./helpers";

describe("R2", () => describeFileStore((test) => test(env.FILES)));
