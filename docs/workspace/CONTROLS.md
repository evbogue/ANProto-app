# ANProto App shared styles and buttons

Use the [ANProto App styles](../../anproto-app/src/index.css) for shared
control variants. Limit view-specific CSS to layout and content needs such
as diff overflow or feed width.

| Role | Existing ANProto App source |
|---|---|
| Page, panels and text | `--anproto-app-page`, `--anproto-app-surface`, `--anproto-app-text`, `--anproto-app-muted` |
| Borders and corners | `--anproto-app-border`, `--anproto-app-control-border`, `--anproto-app-radius` |
| Neutral commands | `--anproto-app-control` and `--anproto-app-control-hover` |
| Primary action | Existing `.primary-action` purple, `#6552d9` |
| Keyboard focus | Existing ANProto App focus outline, `#796afd` |

Use the existing light and dark theme values. Check text and focus contrast
on both backgrounds before applying a style to a new control.

| Pattern | Use |
|---|---|
| Primary button | One leading action per task area where needed. Use a verb such as **Publish revision**. Preserve the existing Social composer controls on migration. |
| Neutral button | Commands such as **Copy clone URL**, **Refresh**, or **Cancel**. Place related controls together and wrap the group at narrow widths. |
| Navigation link | Social, Workspace, repositories, branches, and permalinks. A branch picker uses a native select when it fits. |
| Icon button | Familiar compact actions such as refresh or close. Give each an accessible name and a visible focus outline. Use a text label when the action would be ambiguous. |
| Overflow | Infrequent actions belonging to the current item. Use text labels inside the menu. Reserve confirmation for destructive actions. |

Use native buttons for commands. Keep hover, focus, pressed, pending, and
disabled states visually stable. Size new mobile action targets at least
44 CSS pixels where practical. Show waiting and retry feedback beside the
action and announce results through a status region. A failed request should
leave existing content and any unsent input available.

[Layout and framework](LAYOUT.md) · [Sync and ownership](SYNC.md)
