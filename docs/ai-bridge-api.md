# 本地 AI 接口说明

舞台控制软件运行时会在本机启动 HTTP 服务。AI 可以查看控制台状态和当前工程，也可以在排练模式下编辑动作模板。接口不会准备或执行动作。

| 用途 | 接口 |
|---|---|
| 检查服务 | `GET /api/health` |
| 查看用户所在页面和选择 | `GET /api/view` |
| 读取当前工程配置 | `GET /api/config` |
| 读取设备和动作实时状态 | `GET /api/status` |
| 查询、创建、更新、删除动作模板 | 见[动作模板接口](#动作模板接口) |

## 基本约定

| 项 | 说明 |
|---|---|
| 地址 | `http://127.0.0.1:17890`（启动软件时可用环境变量 `YZ_AI_HTTP_PORT` 改端口） |
| 方法 | 状态与配置接口支持 `GET` / `HEAD`。四个动作模板接口都使用 `POST` |
| 格式 | JSON，UTF-8 编码 |
| Host | 必须是 `127.0.0.1:<端口>`、`localhost:<端口>`、`[::1]:<端口>` 或局域网私有地址（`10.x`、`172.16~31.x`、`192.168.x`、`169.254.x`）加端口，否则返回 403。正常的 HTTP 客户端会自动带上，不用额外设置。服务监听所有网卡，同一局域网的机器也能访问（包括写接口），没有令牌 |
| 跨域 | 不支持，浏览器网页无法直接读取 |
| 单位 | 数值始终使用工程标准单位：长度 mm、速度 mm/s、加速度 mm/s²、角度 °，**不受**软件"系统设置 → 显示单位"影响。详见下方"单位"一节 |
| 可用时间 | 只在软件运行期间可用；连接被拒绝说明软件没有启动 |

### 公共字段

`GET /api/view`、`GET /api/config` 和 `GET /api/status` 的成功响应包含以下公共字段。

| 字段 | 类型 | 说明 |
|---|---|---|
| `version` | number | 数据版本号，内容变化时递增 |
| `updatedAt` | number | 最近一次变化的时间（毫秒时间戳） |

### 缓存与轮询

上述三个 GET 接口支持 `ETag`。轮询时把上次的 ETag 放进 `If-None-Match`，数据没变就返回 `304`，响应体为空。

```bash
curl -s -i -H 'If-None-Match: "s5-1he80nc"' http://127.0.0.1:17890/api/status
```

这三个接口读取服务缓存。界面状态约 50 ms 更新，配置在修改停止约 300 ms 后更新，设备状态约 100 ms 更新。需要立即确认已提交的动作模板时，用模板查询接口。

### 错误

```json
{ "ok": false, "code": "NOT_FOUND", "message": "unknown path /api/xxx" }
```

| HTTP 状态 | code | 原因 |
|---|---|---|
| 403 | `FORBIDDEN_HOST` | Host 地址或端口不符合上面的约定 |
| 404 | `NOT_FOUND` | 路径不存在 |
| 405 | `METHOD_NOT_ALLOWED` | 状态与配置接口要求 GET / HEAD，动作模板接口要求 POST |

模板操作的其他错误码见[动作模板接口](#动作模板接口)。

---

## GET /api/health

用于存活检查。

```json
{
  "ok": true,
  "pid": 176577,
  "uptimeMs": 15410,
  "rendererConnected": true,
  "versions": { "view": 2, "config": 2, "status": 5 }
}
```

`rendererConnected` 为 `false` 表示界面还没连上（比如软件刚启动或正在刷新），这时 `/api/view` 和 `/api/config` 会暂时为空。

---

## GET /api/view：用户在看什么、选了什么

### 示例

```json
{
  "version": 9,
  "updatedAt": 1791604218450,
  "rendererConnected": true,
  "page": "console",
  "path": "/console",
  "ruleId": null,
  "project": { "id": "gz-2025", "name": "2025广州演唱会", "folderName": "2025广州演唱会", "dirty": false },
  "console": {
    "mode": "rehearsal",
    "nav": "sequences",
    "tab": "selection",
    "selection": {
      "objects": [
        { "id": 9, "name": "升降灯架-01" },
        { "id": 10, "name": "升降摆动架-01" }
      ],
      "primaryObjectId": 9,
      "motors": [],
      "treeFocus": null,
      "sequence": { "id": 1, "name": "新建动作序列" }
    }
  }
}
```

### 字段

| 字段 | 说明 |
|---|---|
| `page` | `login` 登录页 / `project-center` 工程中心 / `console` 控制台 / `rule-editor` 规则编辑 / `other`；界面未连上时为 `null` |
| `path` | 界面路由路径 |
| `ruleId` | 在规则编辑页时为当前规则 id，否则为 `null` |
| `project` | 当前打开的工程；没打开时为 `null` |
| `project.dirty` | `true` 表示有未保存的修改 |
| `console` | 只在控制台页面有值，否则为 `null` |
| `console.mode` | `rehearsal` 排练 / `show` 演出 |
| `console.nav` | 左侧导航：`control` 控制 / `devices` 搭建 / `sequences` 动作。演出模式下固定为 `control` |
| `console.tab` | 当前导航下右侧面板的 Tab，见下表 |
| `selection.objects` | 选中的受控物体（即 C++ 协议里的 model），包含 id 和名称 |
| `selection.primaryObjectId` | 主选物体 id；没有时为 `null` |
| `selection.motors` | 选中的电机 |
| `selection.treeFocus` | 工程结构树聚焦的项：`{ kind, id, name }`，`kind` 为 `controlled-object` / `master`（PLC） / `motor`，没有时为 `null` |
| `selection.sequence` | 动作页时间轴编辑器里选中的动作序列；没有时为 `null` |

`console.tab` 的取值：

| nav | tab 取值 |
|---|---|
| `control` | `manual` 手动控制 / `program` 节目 / `log` 日志 / `detail` 详情；右侧面板隐藏时为 `null`；演出模式没有 `manual` |
| `devices` | `structure` 工程结构 / `debug` 调试 / `wizard` 配置向导 / `rules` 规则 |
| `sequences` | `selection` 属性 / `program` 节目管理 |

---

## GET /api/config：当前工程配置

返回当前工程的配置，包含已提交到内存但尚未保存到磁盘的修改。动作编辑器中未提交的草稿不在其中。没有打开工程时 `config` 为 `null`。

### 参数

| 参数 | 说明 |
|---|---|
| `sections` | 只返回指定分区，逗号分隔：`meta`、`setup`、`motion`、`rules`。例如 `?sections=setup,motion` |
| `full` | `1` 或 `true` 时原样返回整份工程文档 |

默认返回 `schemaVersion`、`meta`、`setup`、`motion`、`rules`，并去掉对 AI 没用的 `view`（相机机位）、`snapshots` 和 `meta.wizard`。只需要部分信息时用 `sections`，可以省 token。

### 示例

```json
{
  "version": 2,
  "updatedAt": 1791604114674,
  "revision": 1,
  "dirty": false,
  "config": {
    "schemaVersion": "…",
    "meta": { "id": "gz-2025", "name": "2025广州演唱会", "author": "…", "createdAt": "…", "modifiedAt": "…" },
    "setup": { "plcs": [], "motors": [], "controlledObjects": [], "alignment": {} },
    "motion": { "actionSequences": [] },
    "rules": {}
  }
}
```

### 常用内容

| 路径 | 说明 |
|---|---|
| `revision` | 当前工程的文档修订号，写入模板时与 `config.meta.id` 配合使用 |
| `dirty` | `true` 表示有未保存的修改 |
| `setup.plcs[]` | 主控 PLC：`id`、`ip`、`masterTypeId` |
| `setup.motors[]` | 电机：`id`、`plcId`（所属 PLC）、`controlledObjectId`（绑定的物体，可为 `null`）、`productModel`（型号）、`busNo`（0=C 口，1=D 口）、`params` |
| `setup.controlledObjects[]` | 受控物体：`id`、`name`、`controlType`、`enabledVirtualAxes`、`parentId`（挂载的父物体）、`position` / `dimensions`（mm）、`rotation`（°）、`motionParams` 等 |
| `motion.actionSequences[]` | 动作序列：`id`、`name` 及时间轴内容 |

PLC、物体、电机的 `id` 在同一个工程里互不重复，和 `/api/status` 里的 `id` 一一对应。电机和 PLC 的显示名不保存在配置里，需要名称时看 `/api/status` 或 `/api/view`。

---

## GET /api/status：设备与动作实时状态

先列出配置里的全部设备（没有实时数据、所在主控断开的标为离线），只在实时数据里出现、配置里没有的设备追加在后面，这类设备的 `name` 为 `null`。

### 参数

| 参数 | 说明 |
|---|---|
| `kinds` | 只返回指定种类，逗号分隔：`plcs`、`objects`、`motors`、`actions` |
| `plcs` / `objects` / `motors` / `actions` | 该种类只返回这些 id，逗号分隔。`actions` 填序列 id |

例：`/api/status?kinds=objects,motors&objects=9&motors=3,4`

### 示例

```json
{
  "version": 5,
  "updatedAt": 1791604114674,
  "connection": "connected",
  "plcs": [
    { "id": 14, "name": "主控PLC-01", "ip": "192.168.0.10", "live": true,
      "plcModel": 0, "masterStatus": 1, "simulationStatus": 0, "busStatus": 1,
      "ruleStartStatus": 0, "ruleId": 0, "autoRunStatus": 0, "autoId": 0 }
  ],
  "objects": [
    { "id": 9, "name": "升降灯架-01", "parentId": null, "live": true,
      "status": "running", "statusLabel": "运动", "modelStatus": 17,
      "virtualAxisHPosition": 1200.5, "virtualAxisPPosition": 0, "virtualAxisYPosition": 0 }
  ],
  "motors": [
    { "id": 3, "name": "500KG 数控葫芦轴-C-1", "plcId": 14, "objectId": 9, "live": true,
      "status": "running", "statusLabel": "运动", "axisStatus": 3,
      "actualPosition": 1200.5, "actualSpeed": 150, "actualTorque": 30, "driveAlarmCode": 0 }
  ],
  "actions": [
    { "sequenceId": 1, "name": "新建动作序列", "state": 4, "stateLabel": "运行中",
      "loopCount": 1, "loopCountSet": 3, "runTime": 120 }
  ]
}
```

### 顶层

| 字段 | 说明 |
|---|---|
| `connection` | 软件与 C++ 运行时的连接：`idle` / `connecting` / `connected` / `reconnecting` / `disconnected`。不是 `connected` 时所有设备都没有实时数据 |

### 通用设备字段（plcs / objects / motors）

| 字段 | 说明 |
|---|---|
| `id` | 设备 id，对应配置里的 `id` |
| `name` | 显示名；配置里没有这个设备时为 `null` |
| `live` | `true` 表示有实时数据；`false` 时只有配置信息 |

### plcs

| 字段 | 说明 |
|---|---|
| `ip` | 配置的 IP |
| `masterStatus` | `-1` 未连接 / `0` 初始化中 / `1` 正常 / `2` 挂起 / `3` 配置中 |
| `simulationStatus` | `1` 表示处于仿真模式 |
| `busStatus`、`ruleStartStatus`、`ruleId`、`autoRunStatus`、`autoId`、`plcModel` | PLC 原样上报的值 |

### objects（受控物体）

| 字段 | 说明 |
|---|---|
| `parentId` | 挂载的父物体 id，没有为 `null` |
| `status` | 归类后的状态，见下方"状态取值" |
| `statusLabel` | 中文状态，如 `静止`、`运动`、`耦合中`、`超行程`；没有实时数据时为 `离线` |
| `modelStatus` | PLC 原始状态码 |
| `virtualAxisHPosition` | 虚轴 v1 当前位置。升降类物体为 mm；旋转类物体（配置里 `controlType` 为 `4` 连续旋转或 `10` 单点旋转）为 ° |
| `virtualAxisPPosition` | 虚轴 v2（摆动 X）当前角度，° |
| `virtualAxisYPosition` | 虚轴 v3（摆动 Y / 偏转）当前角度，° |

### motors（电机）

| 字段 | 说明 |
|---|---|
| `plcId` | 所属 PLC |
| `objectId` | 绑定的受控物体，没有为 `null` |
| `status` / `statusLabel` | 归类后的状态 / 中文状态（`断电`、`错误`、`静止`、`运动`、`离线`） |
| `axisStatus` | 原始轴状态码：`0` 断电 / `1` 错误 / `2` 静止 / `3` 运动 |
| `actualPosition` | 实际位置，mm |
| `actualSpeed` | 实际速度，mm/s |
| `actualLoadRate` | 负载率，% |
| `actualTemperature` | 温度，°C |
| `actualTorque`、`actualWeight` | 力矩、称重；电机描述文件里没有标单位 |
| `driveAlarmCode` | 驱动器报警码，`0` 或缺省表示无报警 |
| 其他数值字段 | 不同电机型号额外上报的扩展状态，原样透传 |

### actions（正在运行的动作）

只包含回轨迹中和运行中的动作。`Info|act` 的准备帧（`state = 1`）不会新增或刷新列表项。超过 1 秒未收到该动作的执行状态上报，动作就会从列表中移除。

| 字段 | 说明 |
|---|---|
| `sequenceId` | 动作序列 id，对应配置里的 `motion.actionSequences[].id` |
| `name` | 序列名称 |
| `state` / `stateLabel` | `2` 回轨迹中（运行到轨迹帧）/ `4` 运行中 |
| `loopCount` | 当前第几次循环 |
| `loopCountSet` | 设定的循环次数，`0` 表示无限循环 |
| `runTime` | 轨迹当前运行到的帧 |

### 状态取值（status）

| 值 | 含义 |
|---|---|
| `ready` | 就绪 / 静止 / 未耦合 |
| `running` | 运动中 |
| `warning` | 警告（限位、过载、欠载、刹车反馈异常、耦合中等） |
| `alarm` | 报警（错误停止、超行程、超速解耦等） |
| `disabled` | 已禁用 |
| `offline` | 离线或没有实时数据 |

---

## 动作模板接口

一个模板对应当前工程的一个动作序列。请求和查询结果使用工程原生的 `motion.actionSequences[]` 结构，时间和时长均用**毫秒**。即使只操作一条，也要放入数组。

| 操作 | 路径 | 请求体 | 成功响应 |
|---|---|---|---|
| 查询 | `POST /api/current-project/action-templates/query` | `{"ids":[5,8,5]}` | `200`，按请求顺序返回完整模板数组，重复的 ID 也重复返回 |
| 创建 | `POST /api/current-project/action-templates` | `{"templates":[…]}`，每项都不带 `id` | `201`，按提交顺序返回新 ID 数组，如 `[9,10]` |
| 更新 | `POST /api/current-project/action-templates/update` | `{"templates":[…]}`，每项都带现有 `id` | `204`，无响应体 |
| 删除 | `POST /api/current-project/action-templates/delete` | `{"ids":[5,8]}` | `204`，无响应体 |

`ids` 和 `templates` 必须是非空数组。模板 ID 是 1 到 65535 的整数，如 `5`。查询和创建成功时，响应体就是数组。更新和删除成功后不要再解析 JSON。

### 查询与写入规则

- **查询**直接读取软件当前工程中的序列，包含已提交到工程但尚未写盘的修改，不含编辑器草稿。允许在演出模式下查询，无需动作编辑权限。任一 ID 不存在时返回 `404 TEMPLATE_NOT_FOUND`。
- **创建、更新、删除**要求当前登录用户拥有「编辑动作序列」权限。演出模式下拒绝写入。每个写请求整批提交，任何一项失败都会使整批不生效。更新或删除的同一批内不能重复指定 ID。
- **更新**按 ID 完整替换指定模板。先查询原模板，保留要继续使用的可选字段、块 ID 和区间关联。修改错峰单帧时，引用它的序列也会同步更新相应内容。
- **删除**时，只要有一个模板仍被节目章节使用，整批就会被拒绝。其他序列中的 `sequence-ref` 引用保留已保存的内容，来源删除后不再随来源更新。
- **写入生效后**，工程标记为有未保存的修改。接口不保存工程文件，也不准备或运行设备。可以立即用模板查询接口回查，`GET /api/config` 的缓存约 300 ms 后更新。

### 并发修改保护

创建、更新、删除都可以在请求体顶层传 `projectId`（非空字符串）和 `revision`（非负安全整数）。建议先读 `GET /api/config?sections=meta,motion`，把 `config.meta.id` 填入 `projectId`，把顶层 `revision` 原样传回。顶层 `version` 用于区分缓存内容，不能代替 `revision`。

省略的字段默认取服务收到请求时缓存的工程 ID 和修订号。上一批写入已确认、配置缓存尚未刷新时，连续请求默认使用刚提交的修订号。要防止覆盖读取之后的其他修改，请显式传入读取时的 `projectId` 和 `revision`。工程已切换或修订号不匹配时，返回 `409 VERSION_CONFLICT`。重新读取配置，核对工程和最新内容后再提交。

### 示例

创建一个错峰单帧动作。假设 21 和 22 是工程中已有的两台升降模型，第一台在 GO 时出发，第二台在 100 秒后出发。

```bash
curl -s http://127.0.0.1:17890/api/current-project/action-templates \
  -H 'Content-Type: application/json' \
  -d '{
    "projectId": "gz-2025",
    "revision": 1,
    "templates": [{
      "name": "错峰升降",
      "trajectoryMode": false,
      "blocks": [
        { "id": "a", "kind": "pose", "objectId": 21, "atMs": 0, "pose": { "v1": 100 } },
        { "id": "b", "kind": "pose", "objectId": 22, "atMs": 100000, "pose": { "v1": 300 } }
      ],
      "segments": []
    }]
  }'
```

若创建返回 `[9]`，向 `POST /api/current-project/action-templates/query` 提交 `{"ids":[9]}`，即可读回包含 `"id": 9` 的完整模板。要修改它，把查询返回的数组作为 `templates`，修改相应字段后提交给更新接口。

### 序列结构与运动语义

| 字段 | 说明 |
|---|---|
| `name`、`note` | 名称去掉首尾空格后为 1 至 15 个字符，在工程内唯一。备注可选 |
| `trajectoryMode` | 布尔值，`true` 为强制轨迹，`false` 为非强制轨迹 |
| `loop` | 可选。多帧启用循环要求每个物体的起点、终点位姿闭合。单帧只运行一次 |
| `blocks[]` | 块 ID 是序列内唯一的字符串。支持 `pose`、`instruction`、`static-preset`、`dynamic-preset`、`sequence-ref` |
| `blocks[].pose` | 由 `v1`、`v2`、`v3` 中需要设定的轴组成。多帧中间点未设定的轴按前后设定值之间的曲线经过，全程未设定的轴不受该序列控制 |
| `blocks[].approach` | 可选，只用于没有行程尽头的转动轴：无极旋转的 `v1`、多点摆偏转的 `v3`。`{direction, turns}` 说明怎么从上一个位姿转过来：`direction` 为 `0` 走短弧、`1` 角度增大、`-1` 角度减小，`turns` 是多转的整圈数。不写按短弧。这两根轴的 `pose` 只取 0–360°，超出的取余数，不会变成多转几圈 |
| `blocks[].passSpeeds`、`passSpeedModes` | 多帧经过速度可以手填绝对值，`0` 表示停下。也可以用 `prev` 或 `next` 跟随前一段或后一段的匀速 |
| `segments[]` | `fromRef` 和 `toRef` 关联运动端点。`settings.profiles` 按轴设置 `idle` 或 `trapezoid`，梯形曲线用 `params.accelMs` 和 `params.decelMs` 指定加减速时长。可传空数组使用默认设置 |
| `transitionDefaultsByObject`、`blocks[].moveRates` | 单帧可按对象设置虚轴 1 的速度和加速度，多轴可在位姿块上按轴设置 `{speed, acceleration}`，未指定时使用搭建设定 |
| `sequence-ref` 引用块 | `sequenceId` 指向来源序列，`atMs` 为引用起点。保留 `durationMs`、`orderedObjectIds` 和 `content`，包括嵌套引用及速度设置 |

**单帧**由块内容自动识别。序列只含位姿或静态预设，且每个物体只有一个目标时，`atMs` 表示该物体从 GO 起算的**出发时刻**。准备时根据实际位置、目标位置和速度参数计算到位时间。单帧从头正向运行，不支持就近、反向或推子调速。

**多帧**的位姿块按 `atMs` 指定该时刻的姿态。例如同一物体的两个位姿块分别在 `0` 和 `4000`，表示在 4 秒内从前一个位姿走到后一个位姿。含引用的父序列按多帧处理，引用中的错峰单帧保留各自的出发时间偏移。

### 错误处理

四个 POST 接口都要求 `Content-Type: application/json`，请求体不超过 2 MB。普通 HTTP 客户端可省略 `Origin`，带上时需符合服务的来源检查。以下是失败时返回的错误对象示例。

```json
{ "ok": false, "code": "TEMPLATE_NOT_FOUND", "message": "动作模板不存在" }
```

| HTTP 状态 | code | 原因 |
|---|---|---|
| 400 | `INVALID_JSON` | 请求体不是合法 JSON |
| 400 | `INVALID_SEQUENCE` | 请求结构、ID 或模板字段不合法 |
| 403 | `FORBIDDEN_ORIGIN` | 请求来源不符合约定 |
| 403 | `FORBIDDEN` | 写入时未登录或没有「编辑动作序列」权限 |
| 404 | `TEMPLATE_NOT_FOUND` | 查询、更新或删除的模板不存在 |
| 409 | `NO_PROJECT` | 没有打开工程 |
| 409 | `SHOW_MODE` | 演出模式下拒绝写入 |
| 409 | `BUSY` | 目标正在准备或运行、有未保存的草稿，或工程正处于编辑事务、版本恢复中 |
| 409 | `TEMPLATE_IN_USE` | 要删除的模板仍被节目章节引用 |
| 409 | `VERSION_CONFLICT` | 当前工程或修订号与写入依据不符 |
| 413 | `PAYLOAD_TOO_LARGE` | 请求体超过 2 MB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | 需要 `application/json` |
| 422 | `VALIDATION_FAILED` | 名称冲突、引用的物体不存在、位姿或速度超限、循环不闭合等 |
| 503 | `RENDERER_UNAVAILABLE` | 软件界面尚未连接或正在刷新 |
| 504 | `TIMEOUT` | 界面 5 秒内没有应答。先回查工程状态，再决定是否重试，避免重复创建 |

运动校验失败时可通过 `issues[]` 定位问题。每项包含 `severity`、`code`、`message`，还可能带有 `blockId`、`objectId`、`segmentKey`、`atMs` 或 `suggestedDurationMs`。

---

## 单位

### 接口里的数值

| 量 | 单位 |
|---|---|
| 长度、位置（配置里的 `position`、`dimensions`，物体升降位置，电机位置） | mm |
| 直线轴速度 / 加速度 | mm/s / mm/s² |
| 旋转、摆动、偏转轴速度 / 加速度 | °/s / °/s² |
| 动作模板时间与时长 | ms |
| 角度（物体旋转、摆动、偏转，配置里的 `rotation`） | ° |
| 电机负载率 / 温度 | % / °C |

- 工程文件和 C++ 通讯一律用上面这套单位，接口直接透传，不做换算。
- 电机遥测的单位来自电机型号描述文件 `Configs/motors/<型号>.json` 里每个字段的 `unit`。目前只有 SV660 一个型号，单位如上表。软件界面把收到的值直接当作这个单位显示，没有再乘描述文件里的 `scale`。
- 判断物体升降位置是 mm 还是 °：看 `/api/config` 里该物体的 `controlType`，`4` 和 `10` 是旋转类（°），其他有升降轴的类型是 mm。

### 软件的"显示单位"设置

软件"系统设置 → 界面 → 显示单位"可选 mm / cm / m / in，只影响界面上长度类数值（mm、mm/s、mm/s²）的显示和输入，角度、百分比等不受影响。

- 设置保存在本机，**重启软件后才生效**。
- 修改设置不会改变工程文件、C++ 通讯，也不会改变本接口返回的数值。
- 本接口目前**不返回**用户选的显示单位。如果要按用户习惯的单位回答，需要 AI 自己换算：1 cm = 10 mm，1 m = 1000 mm，1 in = 25.4 mm。

---

## 给 AI 的使用建议

- **回答"用户在看什么"**：先查 `/api/view`。它已经带了名称，通常不用再查别的接口。
- **回答"某个物体现在怎么样"**：从 `/api/view` 拿到选中物体的 id，再查 `/api/status?kinds=objects,motors&objects=<id>`。用电机的 `objectId` 找出绑在这个物体上的电机。
- **回答配置问题**：用 `/api/config?sections=setup` 或 `sections=motion` 按需取，不要每次都取整份。
- **判断实时数据是否可信**：先看 `connection` 和每个设备的 `live`。`live: false` 时只能说明配置，不能说明现场状态。
- **持续关注时**：用 `If-None-Match` 轮询，1 秒左右一次就够了。
- **报数值时带上单位**：长度默认是 mm，角度是 °。旋转类物体的升降位置其实是角度，见"单位"一节。
- **编写动作序列**时先用 `GET /api/config?sections=meta,setup,motion` 读取工程 ID、修订号、物体行程和已有序列，再调用[动作模板接口](#动作模板接口)。写入成功后提醒用户在软件里保存工程。
- **涉及控制操作**：本服务不能让设备动作，执行动作需要用户在软件界面里自己操作。
