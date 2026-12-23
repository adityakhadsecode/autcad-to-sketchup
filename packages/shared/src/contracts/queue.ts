import { z } from "zod";

export const jobMessageSchema = z.object({ job_id: z.string() });
export type JobMessage = z.infer<typeof jobMessageSchema>;
