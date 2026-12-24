import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "../..");
const manifests = JSON.parse(readFileSync(join(root, "src-tauri/gen/schemas/acl-manifests.json"), "utf8")) as Record<string, {
  default_permission?: { permissions: string[] };
  permission_sets: Record<string, { permissions: string[] }>;
  permissions: Record<string, { commands: { allow: string[] } }>;
}>;

type Capability = {
  identifier: string;
  windows?: string[];
  webviews?: string[];
  platforms?: string[];
  permissions: (string | { identifier: string; allow?: { url?: string }[] })[];
};
const capabilities = readdirSync(join(root, "src-tauri/capabilities"))
  .filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(join(root, "src-tauri/capabilities", name), "utf8")) as Capability);

const pluginCommands: Record<string, Record<string, string | string[] | null>> = {
  updater: { check: "check", download: "download", install: "install", downloadAndInstall: "download_and_install" },
  opener: { openUrl: "open_url", openPath: "open_path", revealItemInDir: "reveal_item_in_dir" },
  "clipboard-manager": { writeText: "write_text" },
  process: { relaunch: "restart", exit: "exit" },
  notification: { isPermissionGranted: "is_permission_granted", requestPermission: null, sendNotification: null },
  dialog: { open: "open", save: "save", message: "message", ask: "message", confirm: "message" },
  fs: {
    exists: "exists", stat: "stat", readDir: "read_dir", readFile: "read_file",
    readTextFile: "read_text_file", writeFile: "write_file", writeTextFile: "write_text_file",
    copyFile: "copy_file", rename: "rename", remove: "remove", mkdir: "mkdir",
  },
  http: { fetch: ["fetch", "fetch_send", "fetch_read_body", "fetch_cancel", "fetch_cancel_body"] },
  sql: { load: "load", select: "select", execute: "execute", close: "close" },
  store: { load: "load", get: "get", set: "set", save: "save", delete: "delete", clear: "clear" },
  shell: { open: "open" },
};

type Use = { command: string; file: string };
let cachedUses: Use[] | undefined;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : sourceFiles(file);
    return /\.(ts|tsx)$/.test(entry.name) && !/(\.test\.|\.spec\.|\.d\.ts$)/.test(entry.name) ? [file] : [];
  });
}

function commandsUsed(): Use[] {
  if (cachedUses) return cachedUses;
  const uses: Use[] = [];
  for (const file of sourceFiles(join(root, "src"))) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("@tauri-apps") && !text.includes("plugin:")) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const bindings = new Map<string, { plugin: string; method?: string }>();
    let hasUpdater = false;
    let hasSql = false;
    let hasMenu = false;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
      const module = statement.moduleSpecifier.text;
      const plugin = module.match(/^@tauri-apps\/plugin-(.+)$/)?.[1];
      if (plugin) {
        expect(pluginCommands[plugin], `${relative(root, file)} imports an unaudited plugin: ${plugin}`).toBeDefined();
        hasUpdater ||= plugin === "updater";
        hasSql ||= plugin === "sql";
      }
      hasMenu ||= module === "@tauri-apps/api/menu";
      const group = plugin ?? (module === "@tauri-apps/api/path" ? "core:path" : module === "@tauri-apps/api/menu" ? "core:menu" : module === "@tauri-apps/api" ? "core:app" : "");
      if (!group || !statement.importClause) continue;
      if (statement.importClause.name) bindings.set(statement.importClause.name.text, { plugin: group });
      const named = statement.importClause.namedBindings;
      if (named && ts.isNamespaceImport(named)) bindings.set(named.name.text, { plugin: group });
      if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) {
          if (!element.isTypeOnly) bindings.set(element.name.text, { plugin: group, method: element.propertyName?.text ?? element.name.text });
        }
      }
    }
    const add = (plugin: string, method: string) => {
      const command = plugin.startsWith("core:") ? coreCommands[plugin]?.[method] : pluginCommands[plugin]?.[method];
      expect(command, `${relative(root, file)} uses unaudited ${plugin}.${method}`).not.toBeUndefined();
      if (command === null) return;
      for (const name of Array.isArray(command) ? command : [command]) {
        uses.push({ command: `${plugin}|${name}`, file: relative(root, file) });
      }
    };
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const call = node.expression;
        if (ts.isIdentifier(call)) {
          const binding = bindings.get(call.text);
          if (binding?.method) add(binding.plugin, binding.method);
        } else if (ts.isPropertyAccessExpression(call)) {
          const target = call.expression;
          if (ts.isIdentifier(target)) {
            const binding = bindings.get(target.text);
            if (binding && !binding.method) add(binding.plugin, call.name.text);
            if (binding?.plugin === "core:menu") add("core:menu", call.name.text);
          } else if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression)) {
            const binding = bindings.get(target.expression.text);
            if (binding?.plugin === "core:app") add("core:app", call.name.text);
          }
          if (hasUpdater && ["download", "install", "downloadAndInstall"].includes(call.name.text)) add("updater", call.name.text);
          if (hasUpdater && call.name.text === "close") add("core:resources", "close");
          if (hasSql && ["execute", "select", "close"].includes(call.name.text)) add("sql", call.name.text);
          if (hasMenu && call.name.text === "popup") add("core:menu", "popup");
        }
        if (ts.isIdentifier(call) && call.text === "invoke" && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith("plugin:")) {
          uses.push({ command: node.arguments[0].text.slice("plugin:".length), file: relative(root, file) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (text.includes('import("@tauri-apps/plugin-opener")') && text.includes(".openUrl(")) add("opener", "openUrl");
  }
  return (cachedUses = uses);
}

const coreCommands: Record<string, Record<string, string>> = {
  "core:app": { getVersion: "version", getTauriVersion: "tauri_version" },
  "core:path": { appCacheDir: "resolve_directory", appDataDir: "resolve_directory", documentDir: "resolve_directory" },
  "core:menu": { new: "new", popup: "popup" },
  "core:resources": { close: "close" },
};

function effectivePermissions(platform: string): string[] {
  return capabilities
    .filter((cap) => (cap.windows?.includes("main") || cap.windows?.includes("*") || cap.webviews?.includes("main") || cap.webviews?.includes("*")) &&
      (!cap.platforms || cap.platforms.includes(platform)))
    .flatMap((cap) => cap.permissions.map((permission) => typeof permission === "string" ? permission : permission.identifier));
}

function grantsCommand(identifier: string, wanted: string, seen = new Set<string>()): boolean {
  if (seen.has(identifier)) return false;
  seen.add(identifier);
  const index = identifier.lastIndexOf(":");
  const plugin = identifier.slice(0, index);
  const name = identifier.slice(index + 1);
  const manifest = manifests[plugin];
  if (!manifest) return false;
  const entry = name === "default" ? manifest.default_permission : manifest.permission_sets[name];
  if (entry) return entry.permissions.some((child) => grantsCommand(child.includes(":") ? child : `${plugin}:${child}`, wanted, new Set(seen)));
  return manifest.permissions[name]?.commands.allow?.some((command) => wanted === `${plugin}|${command}`) ?? false;
}

// Application commands the frontend calls with a literal name: `invoke("name")` and `invoke<T>("name")`.
function appCommandsUsed(): Use[] {
  const uses: Use[] = [];
  for (const file of sourceFiles(join(root, "src"))) {
    const text = readFileSync(file, "utf8");
    if (!text.includes("invoke")) continue;
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "invoke") {
        const name = node.arguments[0];
        if (name && ts.isStringLiteralLike(name) && !name.text.startsWith("plugin:")) {
          uses.push({ command: name.text, file: relative(root, file) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  return uses;
}

// The four `generate_handler!` lists in app.rs, keyed by the `cfg` line above each.
function handlerLists(): Record<"iosDebug" | "iosRelease" | "desktopDebug" | "desktopRelease", string[]> {
  const app = readFileSync(join(root, "src-tauri/src/app.rs"), "utf8");
  const lists = [...app.matchAll(/#\[cfg\(all\((not\()?debug_assertions\)?, (not\()?target_os = "ios"\)?\)\)\]\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([^\]]*)\]/g)];
  const named = Object.fromEntries(lists.map(([, release, desktop, body]) => [
    `${desktop ? "desktop" : "ios"}${release ? "Release" : "Debug"}`,
    body.split(",").map((name) => name.trim()).filter(Boolean),
  ]));
  expect(Object.keys(named).sort()).toEqual(["desktopDebug", "desktopRelease", "iosDebug", "iosRelease"]);
  return named as ReturnType<typeof handlerLists>;
}

describe("Tauri ACL", () => {
  it("registers every application command the frontend invokes, in the release list wherever it is in the debug list", () => {
    const lists = handlerLists();
    const debugOnly = new Set(["mark_frontend_ready", "record_frontend_error"]);
    const used = appCommandsUsed();
    expect(used.length).toBeGreaterThan(20);
    for (const { command, file } of used) {
      const registered = Object.values(lists).some((list) => list.includes(command));
      expect(registered, `${file}: ${command} is in no generate_handler! list`).toBe(true);
      if (command.startsWith("ios_")) {
        expect(lists.iosDebug.includes(command) && lists.iosRelease.includes(command), `${file}: ${command} is missing from an iOS list`).toBe(true);
      }
      if (debugOnly.has(command)) continue;
      for (const platform of ["ios", "desktop"] as const) {
        expect(lists[`${platform}Release`].includes(command), `${file}: ${command} differs between the ${platform} debug and release lists`)
          .toBe(lists[`${platform}Debug`].includes(command));
      }
    }
  });

  it("registers the biometric sync unlock commands on every platform and adds no capability for them", () => {
    const commands = ["sync_biometric_available", "sync_biometric_store", "sync_biometric_load", "sync_biometric_delete"];
    const used = new Set(appCommandsUsed().map((use) => use.command));
    for (const command of commands) {
      expect(used.has(command), `${command} is not invoked by the frontend`).toBe(true);
      for (const [name, list] of Object.entries(handlerLists())) {
        expect(list.includes(command), `${command} is missing from the ${name} handler list`).toBe(true);
      }
    }
    expect(JSON.stringify(capabilities)).not.toMatch(/biometric|keychain/i);
    const audit = readFileSync(join(root, "docs/tauri-acl-audit.md"), "utf8");
    for (const command of commands) expect(audit).toContain(`\`${command}\``);
  });

  it("registers the transaction split command on every platform, without a capability entry, and documents it", () => {
    const command = "split_local_transaction";
    expect(appCommandsUsed().filter((use) => use.command === command).map((use) => use.file))
      .toEqual(["src/middlelayers/charts-profit.ts"]);
    for (const [name, list] of Object.entries(handlerLists())) {
      expect(list.includes(command), `${command} is missing from the ${name} handler list`).toBe(true);
    }
    const app = readFileSync(join(root, "src-tauri/src/app.rs"), "utf8");
    expect(app).toMatch(/#\[tauri::command\]\s*async fn split_local_transaction\(/);
    expect(JSON.stringify(capabilities)).not.toContain("split");
    expect(readFileSync(join(root, "docs/tauri-acl-audit.md"), "utf8")).toContain(`\`${command}\``);
  });

  it("places the Windows GUI subsystem attribute on the binary crate", () => {
    const main = readFileSync(join(root, "src-tauri/src/main.rs"), "utf8");
    const app = readFileSync(join(root, "src-tauri/src/app.rs"), "utf8");
    expect(main).toMatch(/^#!\[cfg_attr\(\s*all\(not\(debug_assertions\), target_os = "windows"\),\s*windows_subsystem = "windows"\s*\)\]/);
    expect(app).not.toContain('windows_subsystem = "windows"');
  });

  it("keeps recursive picked backup directories writable beyond the static fs scope", () => {
    const app = readFileSync(join(root, "src-tauri/src/app.rs"), "utf8");
    const desktop = readFileSync(join(root, "src/components/data-management.tsx"), "utf8");
    expect(desktop).toMatch(/directory: true,\s*recursive: true/);
    expect(app).toContain("SELECT data FROM configuration WHERE id = 3");
    // The saved folder is SQL-writable data, so startup grants only Track3's own entries in it.
    expect(app).toMatch(/\.allow_directory\(&grants\.backup_directory, true\)/);
    expect(app).toMatch(/\.allow_file\(&grants\.legacy_file\)/);
    expect(app).not.toMatch(/\.fs_scope\(\)\s*\.allow_directory\(path, true\)/);
    expect(app).toMatch(/run_migrations\([\s\S]*?grant_saved_backup_folder\(\s*app\.handle\(\),\s*&database_path/);
    const security = readFileSync(join(root, "src-tauri/src/startup_security.rs"), "utf8");
    expect(security).toContain('BACKUP_DIRECTORY_NAME: &str = "track3-backup"');
    expect(security).toContain('LEGACY_BACKUP_FILE_NAME: &str = "track3-auto-backup.json"');
    expect(readFileSync(join(root, "src/middlelayers/backup-v2.ts"), "utf8")).toContain("${directory}/track3-backup");
    expect(readFileSync(join(root, "src/middlelayers/data.ts"), "utf8")).toContain('"track3-auto-backup.json"');
  });

  it("keeps the home directory out of the static desktop fs scope and denies credential folders", () => {
    const desktop = capabilities.find((cap) => cap.identifier === "migrated")!;
    const fsScope = desktop.permissions.find((permission) => typeof permission !== "string" && permission.identifier === "fs:scope") as unknown as { allow: string[]; deny: string[] };
    expect(fsScope.allow).toEqual(["$APPDATA/**", "$APPCACHE/**", "$APPCONFIG/**"]);
    expect(JSON.stringify(desktop)).not.toContain('"$HOME/**"');
    expect(fsScope.deny).toEqual(expect.arrayContaining(["$HOME/.ssh", "$HOME/.ssh/**", "$HOME/.aws/**"]));
  });

  it.each(["migrated", "mobile"])("allows every host the %s data fetchers call", (identifier) => {
    const http = capabilities.find((cap) => cap.identifier === identifier)!.permissions
      .find((permission) => typeof permission !== "string" && permission.identifier === "http:default");
    const allowed = new Set((typeof http === "string" ? [] : http?.allow ?? []).map(({ url }) => url));
    const files = [
      ...sourceFiles(join(root, "src/middlelayers/datafetch")),
      join(root, "src/middlelayers/configuration.ts"),
      join(root, "src/middlelayers/license.ts"),
      join(root, "src/middlelayers/public-ip.ts"),
    ];
    const hosts = new Set<string>();
    for (const file of files) {
      const code = readFileSync(file, "utf8").split("\n").filter((line) => !/^\s*(\/\/|\*)/.test(line)).join("\n");
      for (const [, host] of code.matchAll(/https:\/\/([a-z0-9.-]+\.[a-z0-9]+)/g)) hosts.add(host);
      for (const [, host] of code.matchAll(/(?:spot|futures)Host = "([a-z0-9.-]+)"/g)) hosts.add(host);
    }
    // The opt-in analytics endpoint (src/utils/app.ts) uses the EU host of its app key.
    hosts.add("eu.aptabase.com");
    expect(hosts.size).toBeGreaterThan(20);
    for (const host of hosts) expect(allowed.has(`https://${host}/*`), `${identifier} does not allow ${host}`).toBe(true);
  });

  it("lists only fixed HTTPS hosts statically and grants user endpoints at runtime", () => {
    for (const capability of capabilities) {
      const http = capability.permissions.find((permission) => typeof permission !== "string" && permission.identifier === "http:default");
      if (!http || typeof http === "string") continue;
      for (const { url } of http.allow ?? []) {
        expect(url, `${capability.identifier}: ${url}`).toMatch(/^https:\/\/[a-z0-9.-]+\/\*$/);
      }
    }
    for (const [name, list] of Object.entries(handlerLists())) {
      expect(list.includes("allow_user_http_endpoint"), `allow_user_http_endpoint is missing from the ${name} handler list`).toBe(true);
    }
    expect(appCommandsUsed().filter((use) => use.command === "allow_user_http_endpoint").map((use) => use.file))
      .toEqual(["src/middlelayers/user-endpoint-fetch.ts"]);
    for (const file of ["src/middlelayers/ai/provider.ts", "src/middlelayers/ai/orchestrator/llm.ts", "src/middlelayers/sync/s3-client.ts"]) {
      expect(readFileSync(join(root, file), "utf8"), file).toContain('import { userEndpointFetch as fetch } from "@/middlelayers/user-endpoint-fetch"');
    }
  });

  it("targets a window or webview in every capability", () => {
    for (const capability of capabilities) {
      expect((capability.windows?.length ?? 0) + (capability.webviews?.length ?? 0),
        `${capability.identifier} applies to no window or webview`).toBeGreaterThan(0);
    }
  });

  it.each(["macOS", "windows", "linux"] as const)("grants frontend plugin calls to main on %s", (platform) => {
    const permissions = effectivePermissions(platform);
    for (const use of commandsUsed()) {
      if (use.file.startsWith("src/mobile/")) continue;
      expect(permissions.some((permission) => grantsCommand(permission, use.command)),
        `${use.file}: plugin:${use.command} is not granted to main on ${platform}`).toBe(true);
    }
  }, 30_000);

  it("grants mobile plugin calls to main on iOS", () => {
    const permissions = effectivePermissions("iOS");
    for (const use of commandsUsed()) {
      if (use.file.startsWith("src/components/") || use.command === "process|restart") continue;
      expect(permissions.some((permission) => grantsCommand(permission, use.command)),
        `${use.file}: plugin:${use.command} is not granted to main on iOS`).toBe(true);
    }
  }, 30_000);

  it.each(["macOS", "iOS"] as const)("allows HTTP and HTTPS for rendered external links on %s", (platform) => {
    const opener = capabilities
      .filter((cap) => cap.windows?.includes("main") && cap.platforms?.includes(platform))
      .flatMap((cap) => cap.permissions)
      .filter((permission) => typeof permission !== "string" && permission.identifier === "opener:allow-open-url")
      .flatMap((permission) => typeof permission === "string" ? [] : permission.allow ?? [])
      .map((scope) => scope.url);
    expect(opener.some((url) => url?.startsWith("https://")), `${platform} HTTPS links`).toBe(true);
    expect(opener.some((url) => url?.startsWith("http://")), `${platform} HTTP links`).toBe(true);
  });
});
