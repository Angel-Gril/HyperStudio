# 双版审片

用两段等长的本地视频比较同一句声音下的两种选镜。按 A、B 切换画面，声音始终取自 B。点击审片组可以循环这个区间，记录偏好、理由和适用条件，再导出按项目保存的 JSON 反馈。

## 生成页面

使用 Python 3.11 或更高版本和标准库。在同一目录放入 `a.mp4`、`b.mp4` 和 `project.json`。下面的配置对应两段 3 秒的视频。已有工作室重剪清单时，`manifest` 也可以填相对于项目配置的 JSON 文件路径。

```json
{
  "id": "opening-v1",
  "title": "开场选镜",
  "aFile": "a.mp4",
  "bFile": "b.mp4",
  "manifest": {
    "targetDurationMs": 3000,
    "segments": [
      {
        "id": "shot-1",
        "timelineStartMs": 0,
        "timelineEndMs": 3000,
        "sourceStartMs": 5000,
        "sourceEndMs": 8000,
        "purpose": "交代主体的位置"
      }
    ]
  },
  "groups": [
    {
      "id": "opening",
      "title": "第一眼",
      "start": 0,
      "end": 3000,
      "shots": ["shot-1"],
      "prompt": "哪一版更容易找到主体？",
      "a": "先给远景",
      "b": "先给特写",
      "limit": "远景里能认清主体时再试一次"
    }
  ]
}
```

在仓库根目录运行，随后用浏览器打开 `review.html`。

```sh
python -B scripts/reedit-review/build_review.py project.json review.html
```

时间统一使用毫秒，`shots` 引用 B 版镜头 ID。页面内嵌脚本、样式和审片数据，视频按相对路径引用。移动页面时一起保留视频的目录结构。浏览器按项目 ID 和审片组 ID 保存选择，换一组剪法时请使用新的项目 ID。浏览器限制本地存储时可在关闭前导出反馈。

## 核对来源和片尾

- 在项目配置中提供 `picture`、`mix` 和 `registry` 三个文件路径。生成器分别读取画面素材和混音文件的 SHA-256，与本地登记表匹配。登记表是一个 JSON 数组，每项有 `author`、`title`、`url`（公开 HTTPS 链接）和 `sha256`（参考片完整指纹）。可选的 `derivatives` 对象以衍生文件指纹为键，以 `picture-proxy`、`mixed-audio` 等角色为值。
- 两个输入指向同一参考片时显示共同来源。其他情况分别显示已登记作品或「来源待核对」。核对范围是指定的输入文件，重新编码过的文件需要登记新指纹。导出的反馈包含时段、镜头 ID、选项和来源，供后续剪辑复查。
- `finalFile` 和 `finalLabel` 可添加成片入口。`ending` 可设置 `startMs`、`revised`（新版全片）、`excerpt`（新版片尾节选）、`originalNote` 和 `revisedNote`。片尾对照从同一时刻切换 B 版和新版。
- `canvas`、`oldCanvas`、`draft` 可填写本地 HyperStudio 的 ID 字符串，页面将链接到 `http://127.0.0.1:5173`。`auditFile` 可指向本地验收记录。

## 测试

```sh
python -B -m unittest discover -s scripts/reedit-review -p "test_*.py"
```
