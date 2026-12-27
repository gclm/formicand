import { mkdir, readFile } from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Inbox } from "./brain/inbox.js";
import { Conversations } from "./conversations.js";
import { openComputer } from "./computer.js";
import { closeControl, listenControl } from "./control.js";
import { controlAddress } from "../src/kit/link/local.js";
import { Devices } from "./devices.js";
import type { ComputerDriver } from "../src/kit/computer/computer-use.js";
import { detectInstallation, githubRepository, Updater } from "../src/kit/install/updater.js";
import { QUEEN } from "./product.js";
import { AGENT_API, AGENT_FEATURES, type AgentFeature } from "../src/kit/link/api.js";
import { loadIdentity, type AgentIdentity } from "./identity.js";
import { LinkServer, linkPort } from "./link-server.js";
import { Nodes } from "./nodes.js";
import { PairingCodes } from "./pairing.js";
import { Proposals } from "./proposals.js";
import { openSecretStore } from "./secrets.js";
import { serviceHandler, serviceUnavailable } from "./service-routes.js";
import { Channels } from "./channels/hub.js";
import { GitHub } from "./channels/github.js";
import type { Network } from "./channels/transport.js";
import { tailscaleName } from "./tailscale.js";

export interface AgentStatus {
  app: "formicand-agent";
  version: string;
  /** The routes' version and what this Agent offers beyond them; see src/kit/link/api.ts. */
  api: number;
  features: AgentFeature[];
  pid: number;
  startedAt: string;
  home: string;
}

export interface AgentService {
  status: AgentStatus;
  /** Ends the service because it was asked to. */
  close(): Promise<void>;
}

/** How often the tailnet addresses are looked at again, as Tailscale may come up after the Agent. */
const ADDRESS_REFRESH_MS = 30_000;

interface ServiceOptions {
  home: string;
  version: string;
  /** The window driver; by default the native one for this platform. */
  computerDriver?: ComputerDriver;
  channelNetwork?: Network;
  githubNow?: () => number;
  /** Ends the process with this exit status after an update is put in place; by default updates only download. */
  restart?: (code: number) => void;
}

/** Hold the single-instance lock before recovery, including until the last transcript write on exit. */
export async function startAgentService(options: ServiceOptions): Promise<AgentService> {
  const address = controlAddress(options.home);
  await mkdir(options.home, { recursive: true, mode: 0o700 });
  let serve: RequestListener | undefined;
  const server = await listenControl(address, (request, response) => {
    if (serve) return serve(request, response);
    serviceUnavailable(response);
  });
  try {
    const service = await openService(options);
    serve = service.serve;
    let closing: Promise<void> | undefined;
    return {
      status: service.status,
      close() {
        serve = undefined;
        return (closing ??= service.close().finally(() => closeControl(server, address)));
      }
    };
  } catch (error) {
    await closeControl(server, address);
    throw error;
  }
}

async function openService(options: ServiceOptions) {
  const status: AgentStatus = {
    app: "formicand-agent",
    version: options.version,
    api: AGENT_API,
    features: [...AGENT_FEATURES],
    pid: process.pid,
    startedAt: new Date().toISOString(),
    home: options.home
  };
  const store = await openSecretStore(options.home);
  // Read from the keychain when first needed, not at every start.
  let identity: Promise<AgentIdentity> | undefined;
  const loadSelf = () =>
    (identity ??= loadIdentity(store).catch((error: unknown) => {
      identity = undefined;
      throw error;
    }));
  const pairing = new PairingCodes();
  const devices = new Devices(options.home);
  await devices.open();
  const proposals = new Proposals(options.home, store);
  await proposals.open();
  const computer = openComputer(options.home, options.computerDriver);
  // The folder holding dist/agent: a checkout, or an installed copy's app folder.
  const appRoot = fileURLToPath(new URL("../..", import.meta.url)).replace(/[\\/]$/, "");
  const updater = new Updater({
    product: QUEEN,
    home: options.home,
    version: options.version,
    repository: githubRepository(
      JSON.parse(await readFile(join(appRoot, "package.json"), "utf8")) as Parameters<
        typeof githubRepository
      >[0]
    ),
    installation: options.restart
      ? await detectInstallation({ product: QUEEN, appRoot, env: process.env, home: homedir() })
      : { kind: "manual", reason: "这个服务不能自己重启" },
    ...(process.env.FORMICAND_AGENT_RELEASES_URL === undefined
      ? {}
      : { releasesUrl: process.env.FORMICAND_AGENT_RELEASES_URL }),
    idle: () => conversations.idle(),
    restart: (code) => options.restart?.(code)
  });
  // Paired devices' requests arrive on their links and are answered like local ones, within DEVICE_ROUTES.
  const remote = createServer();
  const link = new LinkServer({
    identity: loadSelf,
    devices,
    pairing,
    version: options.version,
    http: remote,
    port: linkPort(process.env)
  });
  const nodes = new Nodes(devices, link);
  const inbox = await Inbox.open(options.home);
  const conversations = new Conversations(options.home, store, nodes, computer, proposals, inbox);
  const channels = new Channels(
    inbox.channels,
    store,
    conversations,
    { home: options.home, nodes },
    options.channelNetwork
  );
  const github = new GitHub({
    home: options.home,
    records: inbox.github,
    conversations,
    channels,
    store,
    nodes,
    network: options.channelNetwork,
    clientId: process.env.FORMICAND_AGENT_GITHUB_CLIENT_ID,
    appSlug: process.env.FORMICAND_AGENT_GITHUB_APP_SLUG,
    now: options.githubNow
  });
  inbox.githubReply = (conversation, text, source, approval) =>
    github.reply(conversation, text, source, approval);
  let addressTimer: NodeJS.Timeout | undefined;
  async function close() {
    clearInterval(addressTimer);
    link.close();
    remote.closeAllConnections();
    updater.close({ asked: true });
    computer.releaseSessions();
    await github.close();
    await channels.close();
    await conversations.close();
  }
  try {
    const main = await conversations.open();
    link.on("presence", () => conversations.look());
    const deviceViews = () =>
      devices.list().map(({ publicKey: _key, reach: _reach, ...shown }) => ({
        ...shown,
        online: link.linkOf(shown.id) !== undefined
      }));
    const serve = serviceHandler({
      status,
      loadSelf,
      settings: { home: options.home, store, brain: conversations },
      pairing,
      devices,
      nodes,
      computer,
      conversations,
      channels,
      github,
      ...main,
      proposals,
      updater,
      link,
      deviceViews
    });
    remote.on("request", serve);
    await link.setAddresses([]);
    const refreshAddresses = () =>
      tailscaleName()
        .then((host) => link.setAddresses("name" in host ? host.addresses : []))
        .catch((error: unknown) => console.error("[link] 没能更新 Tailscale 地址：", error));
    void refreshAddresses();
    addressTimer = setInterval(() => void refreshAddresses(), ADDRESS_REFRESH_MS);
    addressTimer.unref();
    // Only the copy that holds the socket clears an earlier update's leftovers and checks for new ones.
    try {
      await updater.open();
    } catch (error) {
      // An update problem must not keep the Agent from running; the log keeps it.
      console.error("[update] 更新模块没能准备好：", error);
    }
    await channels.open();
    await github.open();
    conversations.start();
    return { status, serve, close };
  } catch (error) {
    await close();
    throw error;
  }
}
