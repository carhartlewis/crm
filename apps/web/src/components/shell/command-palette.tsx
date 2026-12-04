import { useWorkspaces } from "../../lib/workspace-directory.ts";
import add from "@carbon/icons/es/add/16.js";
import book from "@carbon/icons/es/book/16.js";
import certificate from "@carbon/icons/es/certificate/16.js";
import chat from "@carbon/icons/es/chat/16.js";
import checkboxChecked from "@carbon/icons/es/checkbox--checked/16.js";
import debug from "@carbon/icons/es/debug/16.js";
import laptop from "@carbon/icons/es/laptop/16.js";
import security from "@carbon/icons/es/security/16.js";
import link from "@carbon/icons/es/link/16.js";
import plug from "@carbon/icons/es/plug/16.js";
import logout from "@carbon/icons/es/logout/16.js";
import screen from "@carbon/icons/es/screen/16.js";
import arrowsHorizontal from "@carbon/icons/es/arrows--horizontal/16.js";
import sidePanelOpen from "@carbon/icons/es/side-panel--open/16.js";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandItemHint,
  CommandList,
  CommandMatch,
  CommandShortcut,
} from "@comp/ui/components/command";
import { carbonIcon } from "@comp/ui/components/icon";
import { useSidebar } from "@comp/ui/components/sidebar";
import { useTheme } from "@comp/ui/components/theme-provider";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useState, type ComponentType, type ReactNode } from "react";
import { toast } from "sonner";
import { rankSearch, type Searchable } from "@comp/ui/lib/search-rank";
import { useLiveQuery } from "@tanstack/react-db";
import { accessLabels, connectMutation, useConnectionHits } from "../../lib/connections.ts";
import { useCreateSheet } from "../../lib/create-sheet.ts";
import { factRecord, isCurrentFact, useMemoryFacts } from "../../lib/memory-facts.ts";
import { pageById, pageForPath, pages, type Page } from "../../lib/pages.ts";
import { LinkedTitle, RecordMarkView } from "../compliance/visuals.tsx";
import type { LinkedRecord } from "../../lib/compliance/marks.ts";
import { controlByScfId, useRecordHits } from "../../lib/record-search.ts";
import { useOpenRecord, useOpenRecords, type RecordKind } from "../../lib/records.ts";
import type { Control } from "../../lib/compliance/rows.ts";
import { useVisibleChats } from "../../lib/visible-chats.ts";
import { workflowsCollection } from "../../lib/synced-workflows.ts";
import { sessionQuery, signOutMutation } from "../../lib/session.ts";
import { settingsGroups, type SettingsPath } from "../../lib/settings.ts";
import { shortcutKeys, shortcuts, type Shortcut } from "../../lib/shortcuts.ts";
import { switchWorkspaceMutation } from "../../lib/workspaces.ts";
import type { FileRoutesByTo } from "../../routeTree.gen.ts";

const AddIcon = carbonIcon(add);
const ChatIcon = carbonIcon(chat);
const KnowledgeIcon = carbonIcon(book);
const FrameworkIcon = carbonIcon(certificate);
const ControlIcon = carbonIcon(checkboxChecked);
const PentestIcon = carbonIcon(security);
const PentestFindingIcon = carbonIcon(debug);
const DeviceIcon = carbonIcon(laptop);
const LinkIcon = carbonIcon(link);
const LogoutIcon = carbonIcon(logout);
const ConnectionIcon = carbonIcon(plug);
const ThemeIcon = carbonIcon(screen);
const SwitchIcon = carbonIcon(arrowsHorizontal);
const SidebarIcon = carbonIcon(sidePanelOpen);

/** Every page ⌘K can go to: the tabs, settings, and a new workspace. */
type Listed = "/" | Page["to"] | SettingsPath | "/new-workspace";

/**
 * Routes ⌘K leaves out: signed-out and first-run pages, old URLs that redirect, and single
 * chats, which need an id (⌘K finds them by search, below).
 */
type Unlisted =
  | "/sign-in"
  | "/setup-workspace"
  | "/connections"
  | "/companies"
  | "/contacts"
  | "/deals"
  | "/settings/fields"
  | "/spaces"
  | "/spaces/$spaceId"
  | "/chats/$chatId"
  // New workflow opens with ⌥⇧W and from the Workflows page; a workflow needs an id.
  | "/workflows/new"
  | "/workflows/$workflowId"
  // The device agent opens it with its pairing request.
  | "/device-connect";

type Fails<Missing extends never> = Missing;

/**
 * Fails type checking, naming the route, when a page is added that ⌘K neither lists nor
 * leaves out on purpose. List it (a tab or a settings group does that) or add it above.
 */
export type EveryRouteInPalette = Fails<Exclude<keyof FileRoutesByTo, Listed | Unlisted>>;

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly userId: string;
  readonly workspaceId: string;
}

/** Each record kind's results show under, and with the icon of, its tab. */
const recordPages = {
  task: pageById("tasks"),
  person: pageById("people"),
  policy: pageById("policies"),
  vendor: pageById("vendors"),
  risk: pageById("risks"),
  framework: { label: "Frameworks", icon: FrameworkIcon },
  control: { label: "Controls", icon: ControlIcon },
  pentest: { label: "Pentests", icon: PentestIcon },
  pentest_finding: { label: "Pentest findings", icon: PentestFindingIcon },
  device: { label: "Devices", icon: DeviceIcon },
} satisfies {
  readonly [K in RecordKind]: { readonly label: string; readonly icon: ComponentType };
};

/** One run of a result's title with its share of the match highlight. */
const matchedRun = (run: string, ranges: readonly number[] | null) => (
  <CommandMatch ranges={ranges} text={run} />
);

/** At most this many results render while typing; the rest are a narrower query away. */
const RESULT_LIMIT = 50;

/** Facts are sentences that match many queries: at most this many show among the results. */
const FACT_RESULTS = 8;

/** One row of ⌘K. `id` is unique and is cmdk's value for it. */
interface PaletteCommand extends Searchable {
  readonly id: string;
  readonly icon: ComponentType;
  /** A record's avatar or logo, shown in place of the icon. */
  readonly mark?: ReactNode;
  /** Records the label names, shown as their chips with the match highlight kept. */
  readonly links?: readonly LinkedRecord[];
  readonly shortcut?: Shortcut;
  /** The active workspace: shown checked, and not selectable. */
  readonly current?: boolean;
  readonly run: () => void;
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(window.location.href);
    toast.success("Link copied");
  } catch {
    toast.error("Couldn't copy the link");
  }
}

function Keys({ shortcut }: { shortcut: Shortcut | undefined }) {
  return shortcut ? <CommandShortcut>{shortcutKeys(shortcut).join("")}</CommandShortcut> : null;
}

/** The sections in the order they show, each with its commands in order. */
function bySection(commands: readonly PaletteCommand[]) {
  const sections = new Map<string, PaletteCommand[]>();

  for (const command of commands) {
    sections.set(command.section, [...(sections.get(command.section) ?? []), command]);
  }

  return [...sections];
}

/**
 * ⌘K. Its chunk is preloaded when the shell is idle, so the keyboard opens it at once (and,
 * being keyboard-initiated, without animation). Workspaces come from the synced directory. The current page's commands come first.
 */
export default function CommandPalette({
  open,
  onOpenChange,
  userId,
  workspaceId,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const { toggleSidebar } = useSidebar();
  const { setTheme } = useTheme();
  const [, setCreate] = useCreateSheet();
  const current = useRouterState({ select: (state) => pageForPath(state.location.pathname) });
  const { data: session } = useQuery(sessionQuery);

  const workspaces = useWorkspaces(workspaceId);

  const switchWorkspace = useMutation({
    ...switchWorkspaceMutation,
    onError: (error) => toast.error(error.message),
  });

  const signOut = useMutation({
    ...signOutMutation,
    onError: (error) => toast.error(error.message),
  });

  const activeId = session?.session.activeOrganizationId;
  const openRecord = useOpenRecord();
  const openRecords = useOpenRecords();

  const { hits, controls } = useRecordHits(workspaceId);

  // Records are searched, never listed: a workspace can hold thousands. A person leads with
  // their avatar and a vendor with its logo, from synced rows; a device opens over its person.
  const records: PaletteCommand[] = hits.map((hit) => ({
    id: `${hit.kind}:${hit.id}`,
    label: hit.label,
    section: recordPages[hit.kind].label,
    keywords: hit.keywords,
    icon: recordPages[hit.kind].icon,
    mark: hit.mark ? <RecordMarkView mark={hit.mark} size="xs" /> : undefined,
    links: hit.links,
    run: () => void openRecords(hit.sheets),
  }));

  // The workspace's copied memory facts (ADR 0017, 0037), current ones only: forgotten and
  // replaced facts stay in the copy for the graph. Facts about CRM records left with them
  // (spec 4.10). A fact opens Workspace Memory.
  const facts: PaletteCommand[] = useMemoryFacts(workspaceId)
    .filter((fact) => isCurrentFact(fact) && factRecord(fact) === null)
    .map((fact) => ({
      id: `fact:${fact.id}`,
      label: fact.text,
      section: "Knowledge · Workspace",
      icon: KnowledgeIcon,
      run: () => void navigate({ to: "/settings/memory" }),
    }));

  // Chats you can see, searched by title while typing, newest first on a tie. Enter opens the
  // chat.
  const chats: PaletteCommand[] = useVisibleChats(workspaceId).map((item) => ({
    id: `chat:${item.id}`,
    label: item.title,
    section: "Chats",
    icon: ChatIcon,
    run: () => void navigate({ to: "/chats/$chatId", params: { chatId: item.id } }),
  }));

  // Workflows (ADR 0038), searched by name and description while typing; archived ones stay out.
  // Enter opens the editor.
  const { data: workflowRows = [] } = useLiveQuery({
    query: (q) => q.from({ workflow: workflowsCollection(workspaceId) }),
  });

  const workflows: PaletteCommand[] = workflowRows
    .filter((workflow) => workflow.status !== "archived")
    .map((workflow) => ({
      id: `workflow:${workflow.id}`,
      label: workflow.name || "Untitled workflow",
      section: "Workflows",
      keywords: workflow.description ? [workflow.description] : [],
      icon: pageById("workflows").icon,
      run: () =>
        void navigate({ to: "/workflows/$workflowId", params: { workflowId: workflow.id } }),
    }));

  // Apps (ADR 0013), connected or not, searched by name, vendor, domain and summary while
  // typing. The app's row opens Connections filtered to it; an app not connected also has a row
  // per access level that starts its sign-in at once.
  const connect = useMutation({
    ...connectMutation,
    onError: (error) => toast.error(error.message),
  });

  const connections: PaletteCommand[] = useConnectionHits(workspaceId, userId).flatMap((app) => {
    const keywords = [app.name].concat(app.keywords);

    const page: PaletteCommand = {
      id: `connection:${app.id}`,
      label: app.name,
      section: app.connected ? "Connected" : "Connections",
      keywords,
      icon: ConnectionIcon,
      run: () => void navigate({ href: app.href }),
    };

    if (app.connected) return [page];

    return [page].concat(
      (["read", "write"] as const).map((access) => ({
        id: `connect:${app.id}:${access}`,
        label: `Connect ${app.name} (${accessLabels[access].toLowerCase()})`,
        section: "Connections",
        keywords: ["install", "add"].concat(keywords),
        icon: AddIcon,
        run: () => connect.mutate({ integration: app.id, access }),
      })),
    );
  });

  const commands: PaletteCommand[] = [
    ...(current
      ? [
          {
            id: "copy-link",
            label: `Copy link to ${current.label}`,
            section: current.label,
            icon: LinkIcon,
            run: () => void copyLink(),
          },
        ]
      : []),
    {
      id: "create:task",
      label: "New task",
      section: "Go to",
      keywords: ["create", "add", "todo"],
      icon: AddIcon,
      shortcut: shortcuts.newTask,
      run: () => void setCreate("task"),
    },
    {
      id: "create:person",
      label: "New person",
      section: "Go to",
      keywords: ["create", "add", "employee", "people"],
      icon: AddIcon,
      shortcut: shortcuts.newPerson,
      run: () => void setCreate("person"),
    },
    {
      id: "create:policy",
      label: "New policy",
      section: "Go to",
      keywords: ["create", "add", "document"],
      icon: AddIcon,
      shortcut: shortcuts.newPolicy,
      run: () => void setCreate("policy"),
    },
    {
      id: "create:vendor",
      label: "New vendor",
      section: "Go to",
      keywords: ["create", "add", "supplier", "subprocessor"],
      icon: AddIcon,
      shortcut: shortcuts.newVendor,
      run: () => void setCreate("vendor"),
    },
    {
      id: "create:risk",
      label: "New risk",
      section: "Go to",
      keywords: ["create", "add", "register"],
      icon: AddIcon,
      shortcut: shortcuts.newRisk,
      run: () => void setCreate("risk"),
    },
    {
      id: "create:workflow",
      label: "New workflow",
      section: "Go to",
      keywords: ["create", "add", "automation", "automate", "flow"],
      icon: AddIcon,
      shortcut: shortcuts.newWorkflow,
      run: () => void navigate({ to: "/workflows/new" }),
    },
    // The tabs, with their shortcuts. Pinned chats are in the sidebar.
    ...pages.map((page) => ({
      id: `go:${page.to}`,
      label: page.label,
      section: "Go to",
      keywords:
        page.id === "overview" ? ["home", "new chat", "ask", page.description] : [page.description],
      icon: page.icon,
      shortcut: page.shortcut,
      run: () => void navigate({ to: page.to }),
    })),
    {
      id: "go:/settings/frameworks#add",
      label: "Add a framework",
      section: "Go to",
      keywords: ["adopt", "soc 2", "iso 27001", "hipaa", "gdpr"],
      icon: FrameworkIcon,
      run: () => void navigate({ to: "/settings/frameworks" }),
    },
    ...settingsGroups.flatMap((group) =>
      group.pages.map((page) => ({
        id: `go:${page.to}`,
        label: page.label,
        section: `${group.label} settings`,
        keywords: ["preferences"],
        icon: page.icon,
        run: () => void navigate({ to: page.to }),
      })),
    ),
    ...(workspaces.length > 1
      ? workspaces.map((workspace) => ({
          id: `workspace:${workspace.id}`,
          label: `Switch to ${workspace.name}`,
          section: "Workspaces",
          icon: SwitchIcon,
          current: workspace.id === activeId,
          run: () => switchWorkspace.mutate(workspace.id),
        }))
      : []),
    {
      id: "go:/new-workspace",
      label: "Create a workspace",
      section: "Workspaces",
      keywords: ["new"],
      icon: AddIcon,
      run: () => void navigate({ to: "/new-workspace" }),
    },
    {
      id: "toggle-sidebar",
      label: "Toggle sidebar",
      section: "Actions",
      icon: SidebarIcon,
      shortcut: shortcuts.sidebar,
      run: toggleSidebar,
    },
    ...(["light", "dark", "system"] as const).map((theme) => ({
      id: `theme:${theme}`,
      label: `Use ${theme} theme`,
      section: "Actions",
      keywords: ["appearance", "mode"],
      icon: ThemeIcon,
      run: () => setTheme(theme),
    })),
    {
      id: "log-out",
      label: "Log out",
      section: "Actions",
      keywords: ["sign out"],
      icon: LogoutIcon,
      run: () => signOut.mutate(),
    },
  ];

  const select = (command: PaletteCommand) => () => {
    onOpenChange(false);
    command.run();
  };

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search"
      description="Search records, pages and commands"
    >
      <PaletteSearch
        commands={commands}
        records={[...records, ...chats, ...workflows, ...connections, ...facts]}
        controls={controls}
        openControl={(id) => {
          onOpenChange(false);
          void openRecord("control", id);
        }}
        select={select}
        placeholder={
          current ? `Search ${current.label.toLowerCase()} and commands…` : "Search or jump to…"
        }
      />
    </CommandDialog>
  );
}

/**
 * The search box and results. Mounted only while the palette is open, so it opens empty. With
 * no query, commands show under their sections; with one, commands and records show best match
 * first (`rankSearch`), each with its section, so cmdk's own filter is off.
 */
function PaletteSearch({
  commands,
  records,
  controls,
  openControl,
  select,
  placeholder,
}: {
  commands: readonly PaletteCommand[];
  records: readonly PaletteCommand[];
  /** The workspace's controls: an exact SCF id, such as `IAC-02`, opens its control first. */
  controls: readonly Control[];
  openControl: (id: string) => void;
  select: (command: PaletteCommand) => () => void;
  placeholder: string;
}) {
  const [query, setQuery] = useState("");
  const exact = controlByScfId(controls, query);
  const ranked = rankSearch([...commands, ...records], query);
  const isFact = (command: PaletteCommand) => command.id.startsWith("fact:");

  const shownFacts = new Set(
    ranked
      .filter(({ item }) => isFact(item))
      .slice(0, FACT_RESULTS)
      .map(({ item }) => item.id),
  );

  const results = ranked
    .filter(({ item }) => !isFact(item) || shownFacts.has(item.id))
    .slice(0, RESULT_LIMIT);

  const row = (command: PaletteCommand, ranges: readonly number[] | null, hint: boolean) => {
    const Icon = command.icon;

    return (
      <CommandItem
        key={command.id}
        value={command.id}
        data-checked={command.current}
        disabled={command.current}
        onSelect={select(command)}
      >
        {command.mark ?? <Icon />}
        {command.links && command.links.length > 0 ? (
          <span className="min-w-0 truncate">
            <LinkedTitle
              links={command.links}
              ranges={ranges}
              text={matchedRun}
              title={command.label}
            />
          </span>
        ) : (
          <CommandMatch text={command.label} ranges={ranges} />
        )}
        {hint ? <CommandItemHint>{command.section}</CommandItemHint> : null}
        <Keys shortcut={command.shortcut} />
      </CommandItem>
    );
  };

  return (
    <Command loop shouldFilter={false}>
      <CommandInput placeholder={placeholder} value={query} onValueChange={setQuery} />
      <CommandList>
        <CommandEmpty>No results</CommandEmpty>
        {query.trim() === "" ? (
          bySection(commands).map(([section, items]) => (
            <CommandGroup key={section} heading={section}>
              {items.map((command) => row(command, null, false))}
            </CommandGroup>
          ))
        ) : (
          <CommandGroup>
            {exact ? (
              <CommandItem value={`scf:${exact.id}`} onSelect={() => openControl(exact.id)}>
                <ControlIcon />
                <span className="min-w-0 truncate">{`${exact.scf_id} ${exact.name}`}</span>
                <CommandItemHint>Control</CommandItemHint>
              </CommandItem>
            ) : null}
            {results
              .filter(({ item }) => item.id !== `control:${exact?.id ?? ""}`)
              .map(({ item, ranges }) => row(item, ranges, true))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  );
}
