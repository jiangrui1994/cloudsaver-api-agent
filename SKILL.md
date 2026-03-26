---
name: cloudsaver-api-agent
description: Use when an agent needs to call MyCloudSaver backend APIs directly for persistent login state, automatic token refresh, resource search, save workflows, and optional post-save plugin push.
---

# CloudSaver API Agent Skill

## Terminology

- `cs` = `cloudsaver`
- If user says "use cs", interpret it as using CloudSaver deployment and credentials.

## Iron Law

Always call backend APIs through `scripts/cloudsaver-api.mjs`. Do not handcraft raw `/search`, `/save`, or `/plugins/run` requests.

## Workflow Checklist

- [ ] Step 1: Ask user for project URL + account + password (friendly wording)
- [ ] Step 2: Login once and persist session
- [ ] Step 3: Parse search text (main keyword + optional cloud keyword)
- [ ] Step 4: Search once, then apply filtering (cloud keyword + validity + transfer support)
- [ ] Step 5: Show numbered candidate list with cloud type and link
- [ ] Step 6: After candidate selection, ask direct transfer vs browse sub-directory
- [ ] Step 7: If browse mode, support share directory level-by-level open/back/select
- [ ] Step 8: Choose save folder level-by-level open/back/select
- [ ] Step 9: If no default folder for this cloud, ask whether to set current folder as default
- [ ] Step 10: Ask transfer-only vs transfer+push (when cloud has available push plugins), execute and return receipt

## Search and Filter Policy (Required)

After user gives search text:

1. Extract main keyword for `search`.
2. Extract optional cloud filter keywords from user text:
   - `夸克/quark`
   - `115/cloud115/pan115`
   - `123/pan123`
   - `天翼/tianyi/cloud189`
3. Run `search` + `search-links` once and cache context.
4. Run `validate-search-links` by default.
5. Default filters:
   - keep only links matching cloud filter (if user specified one)
   - remove links with invalid validity status (within detectable cloud types)
   - remove unsupported transfer cloud types

Only skip validity filtering when user explicitly requests to skip.

## Search Context Rule (Required)

- Do not re-run search during folder navigation, file selection, save-folder selection, or push selection.
- Re-search only when user explicitly changes keyword.

## User Prompt Style (Required)

This skill is user-facing. Default audience is non-programmers.

- Ask for required info in plain Chinese, not technical parameter names.
- Do not ask users to provide environment variable names.
- Do not tell users to set `CLOUDSAVER_*` or `CS_*` unless user explicitly asks for developer mode.
- In Docker deployment, only ask for the project access URL (frontend URL). Do not ask backend port.

Use these prompt templates:

- `请先告诉我 CloudSaver 的部署地址（例如 https://xxx.com）。`
- `请输入登录账号。`
- `请输入登录密码。`

When missing fields, only ask the missing item(s) in plain language.
Never ask users to input flags like `--base-url/--username/--password` in chat.

## Docker Deployment Rule (Required)

This project is deployed as single exposed frontend port with Nginx reverse proxy:

- User provides project URL only (example: `https://cloudsaver.example.com` or `http://127.0.0.1:8008`)
- API should be called through `/api/*` on the same host
- Do not guide user to fill backend internal port `8009`

## Commands

Run from project root:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs help
```

### 1) Login (persisted)

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs login \
  --base-url "http://127.0.0.1:8008" \
  --username "<username>" \
  --password "<password>"
```

### 2) Search resources + flatten links

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs search \
  --keyword "<keyword>"

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs search-links \
  --keyword "<keyword>"
```

### 3) Select one search link as current context

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs select-search-link \
  --candidate-index 0
```

### 4) Configure default save folder (required for `--direct`)

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs folders-browse \
  --cloud quark \
  --action init

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs folders-browse \
  --cloud quark \
  --action open \
  --child-index 0

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs set-default-folder \
  --cloud quark \
  --from-browse
```

### 5) Share browse + select exact files

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-browse \
  --action init

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-browse \
  --action open \
  --child-index 0

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-select \
  --item-indexes 0,1
```

### 6) Save with selected folder

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs transfer \
  --folder-id "<folder_id>" \
  --use-share-selection
```

### 7) Direct save (uses configured default folder)

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs transfer \
  --cloud quark \
  --direct
```

### 8) List push plugins + save and push

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs list-push-plugins \
  --cloud quark

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs save-and-push \
  --cloud quark \
  --use-share-selection \
  --folder-id "<folder_id>" \
  --push-plugin-id 1

# after transfer/save is completed, push only (must reuse last transfer context)
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs push-last-transfer \
  --push-plugin-id 1
```

### 9) Validate search results (default-on)

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs validate-search-links \
  --keyword "<keyword>" \
  --max-links 30
```

默认会复用最近一次 `search` 的缓存结果（同关键词/同筛选条件），不会重复搜索。  
需要强制重搜时加：`--refresh-search`。

## Built-in Behavior

- Session persistence: saves token and credentials to `~/.cloudsaver-agent/session.json`
- Auto refresh: token nearing expiry triggers auto-login before request
- Auto retry: on `401`, auto-login and retry once
- Unified output: all commands return structured JSON
- Default validity detection: probes cloud links via corresponding `share-info` APIs
- `select-search-link` caches current resource/link context, so follow-up commands can reuse it
- `folders-browse` and `share-browse` support level-by-level navigation and back
- `share-select` + `--use-share-selection` lets transfer use chosen files directly without refetch
- `--direct` no longer falls back to root; it requires preconfigured default folder
- `list-push-plugins` only returns enabled `operationType=2` plugins matching current cloud type
- `push-last-transfer` reuses previous transfer context (`shareCode/shareUrl/selectedItems/folderId/folderPath`) and forbids cloud switch
- Search/folder/share outputs include readable view models with labels:
  - `resourceView` / `candidateView` (search)
  - `folderView` (save folder browse)
  - `itemView` / `selectedView` (share browse/select/save)
  - Each view includes clear markers like `resourceName`/`fileName`/`folderName`, `itemType`, `cloudType`, `cloudTypeLabel`

## Output Display Rule (Required)

When presenting options to user, always prefer `*View` fields over raw `data`:

- Search options: show `candidateIndex + resourceName + cloudTypeLabel(cloudType)`
- Folder options: show `index + folderName + cloudTypeLabel + itemType`
- Share item options: show `index + resourceName(fileName/folderName) + itemType + cloudTypeLabel`
- Selected items confirmation: show `selectedView` only
- Each list prompt must include all actions:
  - `进入 <编号>`（进入该目录）
  - `选择 <编号>`（选择该目录/文件）
  - `选择当前目录`（仅目录选择场景）
  - `返回上一级`

Goal: user can quickly identify **resource name / folder name / cloud drive type** at every step.

## Directory Interaction Prompt Template (Required)

When showing a directory list, always append an operation hint block like:

`可输入：进入 <编号> / 选择 <编号> / 选择当前目录 / 返回上一级`

Do not provide only “输入编号选择” without “进入/选择” distinction.

## Candidate Selection Rule (Required)

When user selects candidate index:

- Default behavior: enter browse mode first (unless user explicitly says direct transfer).
- Immediately show two views:
  - current root directory list (`share-browse --action init`)
  - full folder tree under this share link (for quick pick)
- Resource-side operation hint must include:
  - `进入 <编号>`（进入子目录）
  - `选择 <编号>`（选择该文件/文件夹作为转存资源）
  - `返回上一级`
- Also tell user:
  - can choose from current root list
  - can choose from expanded directory tree directly
- If user explicitly chooses direct mode, continue to save-folder selection.

## Save Folder Rule (Required)

- Save folder selection must support level-by-level open/back.
- Save-folder root layer uses same action style as resource side: `进入 <编号>` / `选择 <编号>` / `选择当前目录` / `返回上一级`.
- Once folder is confirmed, if current cloud has no default folder, ask:
  - `是否将该目录设为当前网盘的默认转存目录？`

## Push Decision Rule (Required)

After save folder is ready:

1. Run `list-push-plugins` for current cloud.
2. If list has entries:
   - Must show numbered plugin list first (id + name + description + cloudType).
   - Must ask user: `仅转存` or `转存并推送`.
   - If user chooses push, user must select one plugin from the shown list.
   - Do not auto-pick plugin.
3. If no entries:
   - execute transfer only and explicitly state no available plugin for this cloud.
4. If user chooses push after transfer is done:
   - Must call `push-last-transfer` and pass only chosen plugin id.
   - Must reuse last transfer context parameters from session (`shareCode/shareUrl/selectedItems/folderId/folderPath`).
   - Do not re-search, do not re-select share items, do not re-select save folder.
   - Do not construct push payload from temporary chat text when session context exists.

## Push Prompt Template (Required)

When plugins are available, use this two-step prompt:

1. `检测到当前网盘有可用推送插件，先选择执行方式：仅转存 / 转存并推送`
2. (if user chooses push) `请选择推送插件编号`

## Constraints

- `save-and-push` calls `/plugins/run`, which requires admin role.
- For token auto-refresh across separate runs, the session file stores credentials for re-login.
- Default API prefix is `/api`, matching Docker + Nginx deployment.
- If you are directly calling backend service (non-Nginx), explicitly pass `--api-prefix ""`.

## Error Handling

- `401`: handled automatically by re-login and single retry
- `403`: usually permission issue (for example plugin run without admin)
- `400`: input/parameter errors
- `429`: throttling; caller should back off and retry later

## Direct Save Prompt Rule (Required)

When asking direct save confirmation, always include target path:

`是否直接转存到默认目录：<folderPath 或 folderId>？`

## References

- Detailed command guide: `references/command-guide.md`
- OpenClaw integration template: `references/openclaw-integration.md`
- Conversation flow spec (CN): `references/conversation-flow-spec.md`
