// The release candidate alone packages this entry, including its own SDK.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { Advisory } from "../core/assessment/advisory";
import type { AdvisoryFactory } from "../core/review/context";
import { claudeAssessor } from "./advisoryClaude";

export const createAdvisory: AdvisoryFactory = (ctx) => new Advisory(ctx, claudeAssessor(query));
