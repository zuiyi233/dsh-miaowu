# 交付格式与阅读器兼容矩阵

本文件记录 `delivery_export` / `/oh-story/delivery` 产出 EPUB、DOCX、TXT 的结构约束、自动验收项和人工验收状态。自动化只能证明文件结构合法，**不能证明某个阅读器打开后的排版效果**；人工验收必须单独勾选，未勾选前不要对外声称“全阅读器兼容”。

## 自动验收命令

```bash
cd packages/dsh-plugin
pnpm exec vitest run tests/delivery-export.test.ts tests/delivery-tool.test.ts tests/delivery-zip.test.ts
```

生成真实样本后，用本机 Python（无需第三方包）做独立结构复核：

```bash
python - <<'PY'
import zipfile, xml.etree.ElementTree as ET
for path in ["长夜行-epub.epub", "长夜行-docx.docx"]:
    with zipfile.ZipFile(path) as archive:
        for name in archive.namelist():
            if name.endswith((".xml", ".opf", ".xhtml", ".rels")):
                ET.fromstring(archive.read(name))
        print(path, "zip+XML ok", archive.namelist())
PY
```

## EPUB 3

| 检查项 | 自动 | 说明 |
| --- | --- | --- |
| ZIP 完整性 / CRC | ✅ | `zipfile.testzip()`、`unzip -t` |
| `mimetype` 为首个条目且不压缩 | ✅ | EPUB OCF 要求 |
| `META-INF/container.xml` → OPF 路径 | ✅ | 测试解析并匹配 |
| OPF：`dc:title`、`dc:language`、`dc:identifier` | ✅ | 缺 title 回退书名 |
| OPF：`dc:creator`、`dc:description`、`dc:date` | ✅ | 可选字段，有则写入 |
| nav / spine / manifest 一一对应 | ✅ | 章节 XHTML 全部进 spine |
| XHTML 可被 XML 解析 | ✅ | 不用 HTML 容错解析 |
| 封面 `cover.png` 进 manifest 与 `properties="cover-image"` | ✅ | 无封面时不伪造 |
| EPUB 3 `dcterms:modified` | ✅ | 导出时间 |
| epubcheck | ❌ 未执行 | 本机有 Java 17，但未安装 epubcheck |
| Apple Books / Calibre / Kobo / ReadEra / Thorium | ⬜ 未人工打开 | 需真机或桌面阅读器 |

## DOCX (OOXML)

| 检查项 | 自动 | 说明 |
| --- | --- | --- |
| ZIP 完整性 | ✅ | 与 EPUB 同一 zip 写入器 |
| `[Content_Types].xml`、`_rels/.rels`、`word/document.xml` 存在 | ✅ | |
| `word/document.xml` 可被 XML 解析 | ✅ | 标题、段落、分页符 |
| `docProps/core.xml` 的 title / creator / description / language | ✅ | 可选字段，有则写入 |
| Microsoft Word / WPS / LibreOffice | ⬜ 未人工打开 | 本机无 LibreOffice |

## TXT

| 检查项 | 自动 | 说明 |
| --- | --- | --- |
| UTF-8 编码、无 BOM | ✅ | |
| 章节标题与正文之间空行 | ✅ | |
| 元数据头（书名 / 作者 / 简介） | ✅ | 可选字段，有则写入 |
| 任意编辑器 / 手机阅读器 | ⬜ 未人工打开 | 纯文本无排版风险 |

## 人工验收记录规则

1. 每次交付记录：阅读器名称、版本、平台、文件名、章节范围、封面/目录/分页是否正常；
2. 把记录写在 `docs/VALIDATION.md` 的交付段，不要只写在提交信息里；
3. 任何一项失败先回到 `delivery-export.ts` 修结构，不要用阅读器特定 hack 掩盖；
4. 未执行的阅读器保持 ⬜，不要把“自动结构通过”写成“阅读器通过”。

## 已知限制

- 不生成 DRM、固定版式（fixed-layout）、媒体叠加（media overlays）；
- 不内嵌自定义字体，阅读器使用系统字体；
- EPUB 目前一章一个 XHTML，超长章节（>200 KB）未拆分；
- DOCX 不生成目录域、页眉页脚、脚注；
- TXT 不含封面图，封面只在 EPUB 中生效。
