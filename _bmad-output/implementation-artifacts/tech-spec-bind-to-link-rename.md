---
title: 'Bind 页面文案优化：Bind → Link'
slug: 'bind-to-link-rename'
created: '2026-07-22'
status: 'implementation-complete'
stepsCompleted: [1, 2, 3, 4]
tech_stack: ['react', 'typescript']
files_to_modify: ['extension/src/entries/popup/components/layout/index.tsx']
code_patterns: ['pageTitles Record 映射路由到标题', '硬编码字符串，无 i18n']
test_patterns: ['无测试文件涉及']
---

# Tech-Spec: Bind 页面文案优化：Bind → Link

**Created:** 2026-07-22

## Overview

### Problem Statement

当前 extension popup 中 bind-pubkey 页面的用户可见文案使用 "Bind" 一词，需要统一改为 "Link" 以匹配产品品牌定位。

### Solution

仅修改 UI 层面用户可见的文案字符串：
- 页面标题：`Bind Pubkey` → `Link Pubkey`
- 按钮文案：`Link Now` / `Linking...` 保持不变（已经是 Link 语义）

不修改任何内部标识符（路由路径、组件名、Topic 常量、SDK 函数名等）。

### Scope

**In Scope:**
- `layout/index.tsx` 第24行：`'/bind-pubkey': 'Bind Pubkey'` → `'/bind-pubkey': 'Link Pubkey'`

**Out of Scope:**
- 路由路径 `/bind-pubkey` 保持不变
- 组件名 `BindPubKey` 保持不变
- `SealxTopic.BIND_PK` 保持不变
- SDK 中的 `bindSealx` / `bindKey` 保持不变
- 其他页面（如 web App.tsx 的 "Bind Public Key"）不在本次范围内

## Context for Development

### Codebase Patterns

- 页面标题通过 `layout/index.tsx` 中的 `pageTitles` Record 映射 pathname → 标题字符串
- bind-pubkey 组件已经使用了 `Link Now` / `Linking...` 文案

### Files to Reference

| File | Purpose |
| ---- | ------- |
| `extension/src/entries/popup/components/bind-pubkey/index.tsx` | Bind 页面组件（按钮文案已为 Link） |
| `extension/src/entries/popup/components/layout/index.tsx` | 页面标题映射（需改 'Bind Pubkey' → 'Link Pubkey'） |

### Technical Decisions

- 仅改 UI 文案，不动内部标识符，零风险
- 改动量极小，不需要测试

## Implementation Plan

### Tasks

1. **修改页面标题** — `layout/index.tsx:24` 将 `'Bind Pubkey'` 改为 `'Link Pubkey'`

### Acceptance Criteria

- Given 用户打开 bind-pubkey 页面，When 页面加载完成，Then 页面标题显示 "Link Pubkey"
- Given 用户打开 bind-pubkey 页面，When 查看操作按钮，Then 显示 "Link Now"（未点击状态）和 "Linking..."（点击后状态）

## Additional Context

### Dependencies

无

### Testing Strategy

手动验证：打开 extension popup，导航至 link-pubkey 页面，确认标题和按钮文案正确。

### Notes

- bind-pubkey/index.tsx 第82行已经是 `{signing ? 'Linking...' : 'Link Now'}`，无需修改
- 当前 git 状态显示 bind-pubkey/index.tsx 已有修改（staged），可能之前的改动