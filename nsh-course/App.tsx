import { cleanup, List, mount, Scroll, signal, Text, View, type JSX } from "nsh";
import { Button, Input } from "nsh/base";
import { Window } from "nsh/desktop";
import process from "process";
import { createClient, displayedEpisodes, MAX_BATCH, selectable, submitText, type Action, type Episode, type Parsed, type Queue, type Task } from "./client";

const ink = "#18323c";
const muted = "#4c626a";
const accent = "#14655c";
const line = "#d7e3df";
const title = {color: ink, fontWeight: "bold" as const, fontSize: 23};
const hint = {color: muted, fontSize: 12};
const field = {flex: 1, minWidth: 120, padding: 10, borderWidth: 1, borderColor: line, borderRadius: 8, color: ink, backgroundColor: "#ffffff"};
const labels: Record<string, string> = {
  queued: "等待下載", parsing: "取得媒體", downloading: "下載中", paused: "已暫停",
  completed: "已完成", ffmpeg_queued: "等待合併", merging: "合併中", converting: "轉換中",
  additional_processing: "處理字幕／附加檔案", failed: "下載失敗", ffmpeg_failed: "合併失敗", invalid: "找不到暫存檔",
};

function Pill(props: {children: JSX.Element; onPress: () => void; disabled?: boolean; primary?: boolean; testID?: string}) {
  return (
    <Button testID={props.testID} disabled={props.disabled} onPress={props.onPress} class="items-center justify-center rounded-lg px-3 py-2 disabled:opacity-40 active:opacity-70"
      style={{backgroundColor: props.primary ? accent : "#e5efeb"}}>
      <Text style={{fontSize: 13, fontWeight: "bold", color: props.primary ? "#ffffff" : ink}}>{props.children}</Text>
    </Button>
  );
}

export function Workspace() {
  const token = signal("");
  const client = signal<ReturnType<typeof createClient> | null>(null);
  const account = signal("");
  const link = signal("");
  const parsed = signal<Parsed | null>(null);
  const selected = signal<string[]>([]);
  const subtitles = signal(true);
  const busy = signal("");
  const message = signal("");
  const error = signal("");
  const queueError = signal("");
  const queue = signal<Queue>({total: 0, tasks: []});
  const detail = signal<Task | null>(null);
  const confirm = signal<Task | null>(null);
  const page = signal<"courses" | "queue">("courses");
  let polling = false;

  const episodeList = () => {
    const snapshot = parsed();
    return snapshot ? displayedEpisodes(snapshot) : [];
  };
  const addable = () => episodeList().filter(selectable);
  const disableSubmit = () => !!busy() || !selected().length || parsed()?.media_info_available === false;

  async function updateQueue(showError: boolean) {
    const api = client();
    if (!api || polling) return;
    polling = true;
    try {
      const data = await api.queue();
      if (client() === api) {
        queue.set(data);
        queueError.set("");
      }
    } catch (e) {
      if (showError && client() === api) queueError.set(errorText(e));
    } finally {
      polling = false;
    }
  }

  const timer = setInterval(() => {
    if (!busy() && page() === "queue") void updateQueue(true);
  }, 2500);
  cleanup(() => clearInterval(timer));

  function errorText(e: unknown) { return e instanceof Error ? e.message : String(e); }

  async function run(label: string, operation: () => Promise<void>) {
    if (busy()) return;
    error.set("");
    message.set("");
    busy.set(label);
    try { await operation(); }
    catch (e) { error.set(errorText(e)); }
    finally { busy.set(""); }
  }

  const sessionToken = process.env.BILI23_COURSE_SESSION_TOKEN;
  function connect(secret = sessionToken ?? token().trim()) {
    if (!secret || busy()) return;
    void run("連線中…", async () => {
      const api = createClient(secret);
      const state = await api.login();
      client.set(api);
      token.set("");
      account.set(state.logged_in && !state.session_expired ? "已登入 B 站" : "未登入或已過期；部分內容無法下載");
      await updateQueue(true);
    });
  }

  if (sessionToken) {
    const start = setTimeout(() => connect(sessionToken), 0);
    cleanup(() => clearTimeout(start));
  }

  function disconnect() {
    if (busy()) return;
    client.set(null);
    account.set("");
    parsed.set(null);
    selected.set([]);
    queue.set({total: 0, tasks: []});
    queueError.set("");
    detail.set(null);
    confirm.set(null);
    page.set("courses");
    error.set("");
    message.set("");
  }

  function parse() {
    const api = client();
    if (!api || !link().trim() || busy()) return;
    void run("解析課程中…", async () => {
      parsed.set(null);
      selected.set([]);
      const data = await api.parse(link());
      parsed.set(data);
      const target = displayedEpisodes(data).find((e) => e.episode_id === data.link_target_episode_id && selectable(e));
      if (target) selected.set([target.episode_id]);
      if (data.media_info_available === false) error.set("已取得選集，但讀不到媒體資訊。請檢查 B 站登入、地區或內容權限。");
    });
  }

  function toggle(episode: Episode) {
    if (busy() || !selectable(episode)) return;
    const id = episode.episode_id;
    if (selected().includes(id)) selected.set(selected().filter((x) => x !== id));
    else if (selected().length < MAX_BATCH) selected.set([...selected(), id]);
  }

  function submit() {
    const api = client();
    const snapshot = parsed();
    if (!api || !snapshot || disableSubmit()) return;
    void run("交給引擎下載…", async () => {
      const result = await api.submit(snapshot, selected(), subtitles());
      message.set(submitText(result));
      selected.set([]);
      page.set("queue");
      await updateQueue(true);
    });
  }

  function change(task: Task, action: Action) {
    const api = client();
    if (!api) return;
    void run("更新任務…", async () => {
      confirm.set(null);
      await api.control(task.task_id, action);
      message.set(action === "pause" ? "已暫停。" : action === "resume" ? "已繼續。" : "已取消並清除該任務的部分下載。");
      await updateQueue(true);
    });
  }

  function showQueue() {
    page.set("queue");
    void updateQueue(true);
  }

  return (
    <View class="flex-1" style={{backgroundColor: "#f4f7f3"}}>
      <View class="flex-row items-center justify-between px-6 py-5 gap-3" style={{backgroundColor: "#143b40"}}>
        <View class="gap-1">
          <Text style={{color: "#9dd9c5", fontSize: 11, fontWeight: "bold"}}>BILI23 / COURSE DESK</Text>
          <Text style={{color: "#ffffff", fontSize: 24, fontWeight: "bold"}}>課程下載器</Text>
        </View>
        <View class="gap-1 items-end">
          <Text style={{color: "#e7f6ef", fontSize: 13}}>{client() ? "本機引擎已連線" : "本機引擎未連線"}</Text>
          <Text style={{color: "#b7dad0", fontSize: 11}}>{client() ? account() : "127.0.0.1:23330"}</Text>
        </View>
      </View>

      <If when={!client()} else={
        <View class="flex-1 gap-4 p-5">
          <View class="flex-row gap-2 items-center">
            <Pill primary={page() === "courses"} onPress={() => page.set("courses")}>選集</Pill>
            <Pill primary={page() === "queue"} onPress={showQueue}>下載佇列</Pill>
            <View class="flex-1" />
            <If when={!sessionToken}><Pill disabled={!!busy()} onPress={disconnect}>中斷連線</Pill></If>
          </View>

          <If when={page() === "courses"} else={
            <View class="flex-1 gap-2">
              <View class="flex-row items-center justify-between">
                <Text style={title}>下載佇列</Text>
                <Pill onPress={() => void updateQueue(true)} disabled={!!busy()}>重新整理</Pill>
              </View>
              <Text style={hint}>顯示 {queue().tasks.length} / {queue().total} 筆，共用舊版引擎的任務與歷史。</Text>
              <If when={!!queueError()}><Text style={{color: "#a02f31"}}>{queueError()}</Text></If>
              <If when={!!confirm()}>
                <View class="gap-2 p-3 rounded-lg" style={{backgroundColor: "#ffede5"}}>
                  <Text style={{color: ink}}>取消「{confirm()?.title}」？已下載的部分檔案會刪除。</Text>
                  <View class="flex-row gap-2">
                    <Pill onPress={() => confirm.set(null)}>保留任務</Pill>
                    <Pill primary disabled={!!busy()} onPress={() => { const t = confirm(); if (t) change(t, "cancel"); }}>確認取消</Pill>
                  </View>
                </View>
              </If>
              <If when={!!detail()}>
                <View class="gap-2 p-3 rounded-lg" style={{backgroundColor: "#e5efeb"}}>
                  <Text style={{color: ink}}>{detail()?.title}</Text>
                  <Text style={hint}>{detail()?.file_path ?? "引擎尚未產出可顯示的檔案路徑。"}</Text>
                  <Pill onPress={() => detail.set(null)}>關閉詳情</Pill>
                </View>
              </If>
              <If when={!queue().tasks.length && !queueError()}><Text style={hint}>目前沒有任務。</Text></If>
              <List class="flex-1" each={queue().tasks} estimatedItemSize={64} keyExtractor={(t) => t.task_id}>
                {(row) => (
                  <View class="flex-row items-center gap-2 px-3 py-2 mb-1 rounded-lg" style={{backgroundColor: "#ffffff"}}>
                    <View class="flex-1 gap-1">
                      <Text style={{color: ink}}>{row().title}</Text>
                      <Text style={hint}>{labels[row().status] ?? row().status}　{row().progress}%</Text>
                    </View>
                    <Pill disabled={!!busy()} onPress={() => void run("讀取詳情…", async () => {
                      const api = client(); if (api) detail.set(await api.task(row().task_id));
                    })}>詳情</Pill>
                    <If when={row().status === "downloading"}>
                      <Pill disabled={!!busy()} onPress={() => change(row(), "pause")}>暫停</Pill>
                    </If>
                    <If when={row().status === "paused"}>
                      <Pill disabled={!!busy()} onPress={() => change(row(), "resume")}>繼續</Pill>
                    </If>
                    <If when={["queued", "downloading", "paused", "failed"].includes(row().status)}>
                      <Pill disabled={!!busy()} onPress={() => confirm.set(row())}>取消</Pill>
                    </If>
                  </View>
                )}
              </List>
            </View>
          }>
            <View class="flex-1 gap-3">
              <Text style={title}>每節一個影片檔</Text>
              <Text style={hint}>貼上 B 站連結，選好課程。影片以單節標題命名，方便直接交給筆記流程。</Text>
              <View class="flex-row gap-2 items-center">
                <Input testID="course-link" style={field} value={link()} disabled={!!busy()} placeholder="貼上課程連結或 BV 編號"
                  onChange={({value}) => { link.set(value); parsed.set(null); selected.set([]); }} onSubmit={parse} />
                <Pill primary disabled={!link().trim() || !!busy()} onPress={parse}>解析連結</Pill>
              </View>
              <View class="flex-row flex-wrap gap-2 items-center">
                <Pill disabled={!!busy() || !addable().length} onPress={() => selected.set(addable().slice(0, MAX_BATCH).map((e) => e.episode_id))}>選取前 200 節</Pill>
                <Pill disabled={!!busy() || !selected().length} onPress={() => selected.set([])}>清除勾選</Pill>
                <Pill disabled={!!busy()} onPress={() => subtitles.set(!subtitles())}>{subtitles() ? "SRT 字幕：開" : "SRT 字幕：關"}</Pill>
                <Text style={hint}>勾選 {selected().length} / {MAX_BATCH}</Text>
              </View>
              <If when={!!parsed()}>
                <Text style={hint}>顯示 {episodeList().length} / {parsed()?.total} 節。已下載與需單獨解析的項目不能直接勾選。</Text>
              </If>
              <List class="flex-1" each={episodeList()} estimatedItemSize={54} keyExtractor={(e) => e.episode_id}>
                {(row) => (
                  <Button disabled={!!busy() || !selectable(row())} onPress={() => toggle(row())}
                    class="flex-row items-center px-3 py-2 mb-1 gap-2 rounded-lg disabled:opacity-60"
                    style={{backgroundColor: selected().includes(row().episode_id) ? "#dcefe6" : "#ffffff"}}>
                    <Text style={{color: accent}}>{selected().includes(row().episode_id) ? "已勾選" : "未勾選"}</Text>
                    <View class="flex-1 gap-1">
                      <Text style={{color: ink}}>{row().title}</Text>
                      <Text style={hint}>{row().needs_reparse ? "需單獨解析" : row().already_downloaded ? "已下載／已入列" : row().number || `第 ${row().episode_id} 節`}</Text>
                    </View>
                  </Button>
                )}
              </List>
              <View class="flex-row items-center justify-between">
                <Text style={hint}>MP4 音視訊合併 · 輸出位置沿用 Bili23 設定</Text>
                <Pill testID="submit" primary disabled={disableSubmit()} onPress={submit}>加入佇列</Pill>
              </View>
            </View>
          </If>
        </View>
      }>
        <Scroll class="flex-1">
          <View class="gap-4 p-6">
            <Text style={title}>連線到 Bili23</Text>
            <If when={sessionToken} else={<>
            <Text style={hint}>先開啟此分支的 Bili23 引擎，在「設定 → 進階 → MCP 伺服器」啟用 MCP。連接埠使用 23330。</Text>
            <View class="flex-row gap-2 items-center">
              <Input testID="mcp-token" style={field} masked autoComplete="off" disabled={!!busy()} value={token()} placeholder="貼上 MCP 存取權杖"
                onChange={({value}) => token.set(value)} onSubmit={() => connect()} />
              <Pill primary disabled={!token().trim() || !!busy()} onPress={() => connect()}>連線</Pill>
            </View>
            <Text style={hint}>權杖僅保留於目前視窗，不寫入磁碟。登入、儲存位置和 FFmpeg 仍在原版設定。</Text>
            </>}>
              <Text style={hint}>使用這次啟動的本機引擎，不需要手動輸入權杖。</Text>
              <Pill primary disabled={!!busy()} onPress={() => connect()}>重新連線</Pill>
            </If>
          </View>
        </Scroll>
      </If>

      <If when={!!(busy() || error() || message())}>
        <Text class="px-5 py-2" style={{color: error() ? "#a02f31" : ink, backgroundColor: error() ? "#fbeae4" : "#e5efeb"}}>
          {busy() || error() || message()}
        </Text>
      </If>
    </View>
  );
}

mount(() => <Window id="main">{Workspace}</Window>);
