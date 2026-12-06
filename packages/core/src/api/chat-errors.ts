import { AgentUnavailable, Forbidden, Invalid, NoActiveWorkspace, NotFound } from "./errors.ts";

export const ChatErrors = [NotFound, NoActiveWorkspace, Invalid, Forbidden, AgentUnavailable];
