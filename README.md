# 菠萝包小说 MCP

在 MCP 客户端中搜索 SF 轻小说公开作品、查看目录和试读章节。服务使用 stdio 和本地 SQLite，要求 Node.js 24。

## 安装与接入

```powershell
cd C:\Users\StarfishCan\sfacg-novel-mcp
npm ci
```

支持 `mcpServers` 配置的客户端可以添加以下条目。其他客户端使用同一个启动命令和脚本路径。

```json
{
  "mcpServers": {
    "sfacg": {
      "command": "node",
      "args": ["C:/Users/StarfishCan/sfacg-novel-mcp/server.mjs"]
    }
  }
}
```

默认索引位于项目的 `data/catalog.sqlite`。可通过 `SFACG_CATALOG_PATH` 指定其他位置。

## 工具

| 工具 | 示例参数 | 作用 |
|---|---|---|
| `search_novels` | `{"query":"仿生女仆不是你的亡妻代餐","limit":3}` | 查本地书目和官网搜索的首屏，返回匹配依据、来源及覆盖范围 |
| `get_novel` | `{"id":"787892"}` | 读取并更新官方作品详情 |
| `list_chapters` | `{"id":"787892","limit":5}` | 读取目录，使用 `nextCursor` 翻页 |
| `read_chapter` | `{"id":"787892","chapterId":"10001201","limit":2000}` | 读取公开正文，使用 `nextOffset` 续读 |
| `get_catalog_status` | `{}` | 查看书目数量、各分区同步进度和缺口 |
| `sync_catalog` | `{"category":"科幻","status":"已完结","maxPages":10}` | 从该分区的游标续扫，最多 30 页一批 |
| `list_comments` | `{"id":"787892","kind":"long","sort":"latest"}` | 分页读取短评或长书评列表，官网维护时返回 `maintenance` |
| `get_comment` | `{"id":"787892","commentId":"17982857"}` | 按评论 ID 打开公开详情，使用 `nextOffset` 续读 |
| `get_rewards` | `{"id":"787892"}` | 读取打赏次数、排名、公开榜单和近期记录 |
| `get_monthly_tickets` | `{"id":"787892"}` | 读取本月月票数、排名和近期投票记录 |
| `list_paragraph_comments` | `{"id":"787892","chapterId":"10001201"}` | 校验章节。公开段评来源尚未验证，当前返回 `unavailable` |

查询题材可传 `mode: "description"` 并使用短关键词，例如 `赛博朋克 仿生人`。这个模式查询本地索引，量取决于已同步的书目。标签过滤会在有限的作品详情查询预算内核对，结果中的 `skippedUnverified` 和 `failures` 可用于判断是否需要继续查找。

同步可以按分类、连载状态或两者组合执行。相同参数再次调用会从上次的游标继续。传 `restart: true` 可从第一页刷新同一分区。索引按作品 ID 合并。各分区的 `no_next_link` 表示网页没有给出下一页。站方分页上限、更新造成的排序变化和 App 独有作品都可能影响覆盖。同步不会自动删除已收录的作品。正文章节按需获取，数据库只保存书目信息及同步进度。VIP、空正文和页面请求失败会以访问状态返回。

## 验收

```powershell
node smoke.mjs
```

脚本以 stdio 客户端连接服务，使用内存索引，验证找书、目录、试读、书库续扫、评论接口状态、单篇书评、打赏、月票和段评状态。运行需要连接官网。
