# Issue tracker — GitHub

规格和任务以 Quick-Z/inkstream 的 GitHub Issues 为准。使用 `gh` 操作。
每次会话首次发布前运行 `gh repo view --json nameWithOwner`，目标不符时先确认。

## 规格与任务

- 发布规格时创建主 Issue，拆分任务时按依赖顺序创建子 Issue。
- 规格和验收边界明确后使用 `ready-for-agent`。是否能开工还要检查阻塞关系。
- 读取任务时运行 `gh issue view <编号> --json number,title,body,labels,comments,parent,blockedBy,subIssues`。
- 列出待办用 `gh issue list --state open --label ready-for-agent`。优先选未指派且没有开放阻塞项的子任务。
- 创建任务用 `gh issue create --title "标题" --body-file <正文文件> --label ready-for-agent`。子任务加 `--parent <主编号>`，有前置任务时加 `--blocked-by <编号列表>`，多个编号用逗号分隔。
- 补设关系用 `gh issue edit <子编号> --parent <主编号>` 或 `--add-blocked-by <前置编号>`。父子关系表示归属，原生阻塞关系决定顺序。
- 用 `gh issue view <编号> --json blockedBy --jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'` 核对未完成依赖数。
- 调整标签用 `gh issue edit <编号> --add-label <标签>` 或 `--remove-label <标签>`。需要关闭时先用 `gh issue comment` 说明结果，再用 `gh issue close` 关闭对应任务。

## Pull requests as a triage surface

**PRs as a request surface: no.** 外部 PR 默认不进入需求队列。
