export const ENDPOINT = "http://127.0.0.1:23330/mcp";
export const MAX_BATCH = 200;
const REVISION = /^[0-9a-f]{64}$/;

export type Episode = {
  episode_id: string;
  title: string;
  number: string;
  duration: number;
  needs_reparse?: boolean;
  already_downloaded?: boolean;
};
export type Parsed = {
  parse_revision: string;
  total: number;
  episodes: Episode[];
  link_target_episode_id?: string;
  link_target_episode?: Episode;
  media_info_available?: boolean;
};
export type Task = {task_id: string; title: string; status: string; progress: number; file_path?: string};
export type Queue = {total: number; tasks: Task[]};
export type Submit = {created?: number; submitted?: number; duplicates?: string[]; notes?: string[]};
export type Action = "pause" | "resume" | "cancel";

export function courseLink(value: string): string {
  const link = value.trim();
  if (/^(?:BV[0-9A-Za-z]{10}|(?:av|ep|ss)\d+)$/i.test(link)) return link;
  try {
    const url = new URL(link);
    const allowed = url.hostname === "bilibili.com" || url.hostname.endsWith(".bilibili.com") || url.hostname === "b23.tv";
    if (url.protocol === "https:" && allowed && !url.username && !url.password && !url.port) return url.href;
  } catch {
    // Tell the user which inputs are supported.
  }
  throw new Error("請輸入 B 站 HTTPS 連結、b23.tv 短網址或 BV／av／ep／ss 編號。");
}

export function displayedEpisodes(parsed: Parsed): Episode[] {
  const extra = parsed.link_target_episode;
  return extra && !parsed.episodes.some((e) => e.episode_id === extra.episode_id)
    ? [...parsed.episodes, extra] : parsed.episodes;
}

export function selectable(e: Episode): boolean {
  return !e.needs_reparse && !e.already_downloaded;
}

export function submitText(result: Submit): string {
  if (result.submitted !== undefined && result.created === undefined) {
    return "已送出，但引擎尚未確認建立。請先查看佇列，不要重複送出。";
  }
  const created = result.created ?? 0;
  const skipped = result.duplicates?.length ?? 0;
  return `已建立 ${created} 筆下載任務。${skipped ? `略過 ${skipped} 筆重複項目。` : ""}`;
}

type RPC<T> = {
  jsonrpc?: string;
  id?: number;
  error?: {message: string};
  result?: {isError?: boolean; content?: {text?: string}[]; structuredContent?: T};
};
export function createClient(token: string, request: typeof fetch = fetch) {
  let nextID = 0;
  async function call<T>(name: string, args: Record<string, unknown> = {}, timeout = 30_000): Promise<T> {
    const id = ++nextID;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await request(ENDPOINT, {
        method: "POST", redirect: "error", signal: controller.signal,
        headers: {"Authorization": `Bearer ${token}`, "Content-Type": "application/json", "Accept": "application/json"},
        body: JSON.stringify({jsonrpc: "2.0", id, method: "tools/call", params: {name, arguments: args}}),
      });
      if (response.status === 401 || response.status === 403) throw new Error("MCP 驗證失敗，請確認舊版 Bili23 的權杖與設定。");
      if (!response.ok) throw new Error(`本機引擎回傳 HTTP ${response.status}。`);
      const rpc = await response.json() as RPC<T>;
      if (rpc.jsonrpc !== "2.0" || rpc.id !== id) throw new Error("本機引擎的回應與請求不符。");
      if (rpc.error) throw new Error(rpc.error.message);
      if (rpc.result?.isError) throw new Error(rpc.result.content?.[0]?.text || "本機引擎拒絕了這個操作。");
      if (!rpc.result || rpc.result.structuredContent === undefined) throw new Error("本機引擎沒有回傳結構化資料。");
      return rpc.result.structuredContent;
    } catch (e) {
      if (controller.signal.aborted) throw new Error("等待本機引擎逾時。若剛送出任務，請先檢查佇列。");
      if (e instanceof TypeError) throw new Error("無法連線，請確認舊版 Bili23 已開啟，且 MCP 使用連接埠 23330。");
      throw new Error((e instanceof Error ? e.message : String(e)).split(token).join("[已遮蔽]"));
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    login: () => call<{logged_in: boolean; session_expired?: boolean}>("get_login_status"),
    queue: () => call<Queue>("list_tasks", {state: "all", limit: 100}),
    task: (id: string) => call<Task>("get_task_status", {task_id: id}),
    control: (id: string, action: Action) => call<{action: string}>(`${action}_task`, {task_id: id}),
    async parse(link: string): Promise<Parsed> {
      const data = await call<Parsed>("parse_url", {url: courseLink(link), limit: 500}, 165_000);
      if (typeof data.parse_revision !== "string" || !REVISION.test(data.parse_revision)) {
        throw new Error("引擎版本不支援安全選集。請用此分支啟動 Bili23 引擎後再解析。");
      }
      return data;
    },
    submit(parsed: Parsed, selection: string[], subtitles: boolean) {
      const allowed = new Set(displayedEpisodes(parsed).filter(selectable).map((e) => e.episode_id));
      const ids = [...new Set(selection)];
      if (!ids.length || ids.length > MAX_BATCH || ids.some((id) => !allowed.has(id))) {
        throw new Error("選集已失效或超過 200 筆，請重新勾選。");
      }
      return call<Submit>("create_download", {
        episode_ids: ids, parse_revision: parsed.parse_revision, course_preset: true, redownload: false,
        options: {
          media: "video+audio", container: "mp4", subtitle: subtitles, subtitle_format: "srt",
          embed_subtitle: false, danmaku: false, embed_danmaku: false, cover: false,
          attach_cover: false, metadata: false, chapter: false,
        },
      }, 100_000);
    },
  };
}
