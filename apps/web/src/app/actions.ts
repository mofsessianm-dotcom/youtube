"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createEpisode, sendControl } from "@tbbe/core";
import { services } from "@/lib/services";

const DemoForm = z.object({
  failFirstAttempt: z.boolean(),
  cSleepSec: z.coerce.number().int().min(0).max(600),
  costCapUsd: z.coerce.number().positive().max(1000),
  cChargeEstimateUsd: z.coerce.number().nonnegative().max(1000),
});

/** Creates a milestone 0 demo episode and asks the worker to start it. */
export async function startDemoRun(formData: FormData): Promise<void> {
  const form = DemoForm.parse({
    failFirstAttempt: formData.get("failFirstAttempt") === "on",
    cSleepSec: formData.get("cSleepSec") ?? 10,
    costCapUsd: formData.get("costCapUsd") ?? 10,
    cChargeEstimateUsd: formData.get("cChargeEstimateUsd") ?? 0.001,
  });
  const { db, queue } = services();
  const episode = await createEpisode(db, {
    workingTitle: "Milestone 0 demo",
    pipeline: "m0-demo",
    costCapUsd: form.costCapUsd,
  });
  await sendControl(queue, {
    action: "start",
    episodeId: episode.id,
    input: {
      failFirstAttempt: form.failFirstAttempt,
      cSleepMs: form.cSleepSec * 1000,
      cChargeEstimateUsd: form.cChargeEstimateUsd,
    },
  });
  redirect(`/episodes/${episode.id}`);
}

const EpisodeAction = z.object({ episodeId: z.string().uuid(), action: z.enum(["resume", "rerun"]) });

export async function episodeAction(formData: FormData): Promise<void> {
  const { episodeId, action } = EpisodeAction.parse({
    episodeId: formData.get("episodeId"),
    action: formData.get("action"),
  });
  await sendControl(services().queue, { action, episodeId });
  revalidatePath(`/episodes/${episodeId}`);
}
