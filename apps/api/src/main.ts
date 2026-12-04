import { SlackRoutes } from "./http/slack.ts";
import { MailMessages } from "./services/mail-messages.ts";
import { MailSender } from "./services/mail-send.ts";
import { MailDrafts } from "./services/mail-drafts.ts";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import { HttpRouter } from "effect/http";
import { AppConfig } from "./config.ts";
import { Routes } from "./http/routes.ts";
import { Auth } from "./services/Auth.ts";
import { Chats } from "./services/Chats.ts";
import { Companies } from "./services/Companies.ts";
import { CompTools } from "./services/comp-tools.ts";
import { Electric } from "./services/Electric.ts";
import { Fields } from "./services/Fields.ts";
import { ChatFiles, Images } from "./services/Images.ts";
import { Intel } from "./services/Intel.ts";
import { Memory } from "./services/Memory.ts";
import { Money } from "./services/Money.ts";
import { Records } from "./services/Records.ts";
import { SavedViews } from "./services/SavedViews.ts";
import { Skills } from "./services/Skills.ts";
import { Kv } from "./services/Kv.ts";
import { Postgres } from "./services/Postgres.ts";
import { WorkflowEngine } from "./services/WorkflowEngine.ts";
import { Hub } from "./services/hub/Hub.ts";
import { WorkflowQueue } from "./services/WorkflowQueue.ts";
import { Workflows } from "./services/Workflows.ts";
import { Tracking } from "./services/Tracking.ts";
import { Usage } from "./services/Usage.ts";
import { Compliance } from "./services/Compliance.ts";
import { Controls } from "./services/Controls.ts";
import { Evidence } from "./services/Evidence.ts";
import { People } from "./services/People.ts";
import { Policies } from "./services/Policies.ts";
import { Risks } from "./services/Risks.ts";
import { Tasks } from "./services/Tasks.ts";
import { Vendors } from "./services/Vendors.ts";
import { VendorDocuments } from "./services/vendor-documents.ts";
import { VendorFindings } from "./services/vendor-findings.ts";
import { Pentests } from "./services/pentests/Pentests.ts";
import { Devices } from "./services/devices/Devices.ts";
import { TrustCenter } from "./services/trust-center/TrustCenter.ts";
import { EvidenceCaptures } from "./services/evidence-captures.ts";
import { Scans } from "./services/scans/Scans.ts";
import { BrowserSignins } from "./services/browser-signins.ts";
import { ConnectionsLive } from "./services/connections-live.ts";
import { DesktopCaptures } from "./services/browser-evidence/desktop-captures-live.ts";

const Server = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* AppConfig;

    const Cors = HttpRouter.cors({ allowedOrigins: [config.webOrigin.origin], credentials: true });

    return HttpRouter.serve(Layer.mergeAll(Routes, SlackRoutes, Cors)).pipe(
      Layer.provide([
        Auth.layer,
        MailDrafts.layer,
        MailMessages.layer,
        MailSender.layer,
        Companies.layer,
        Records.layer,
        Intel.layer,
        Fields.layer,
        Hub.layer,
        WorkflowQueue.layer,
        WorkflowEngine.layer,
        Workflows.layer,
        Kv.layer,
        Postgres.layer,
        Chats.layer,
        CompTools.layer,
        Electric.layer,
        ConnectionsLive,
        Scans.live,
        Pentests.live,
        Skills.layer,
        Memory.layer,
        Money.layer,
        SavedViews.layer,
        Images.layer,
        ChatFiles.layer,
        Tracking.layer,
        Usage.layer,
        Compliance.layer,
        Controls.layer,
        Evidence.layer,
        EvidenceCaptures.layer,
        Tasks.layer,
        People.layer,
        Policies.layer,
        Vendors.layer,
        Risks.layer,
        VendorFindings.layer,
        VendorDocuments.layer,
        Devices.layer,
        TrustCenter.layer,
        BrowserSignins.layer,
        DesktopCaptures.layer,
      ]),
      Layer.provide(BunHttpServer.layer({ port: config.port })),
    );
  }),
);

Layer.launch(Server).pipe(BunRuntime.runMain);
