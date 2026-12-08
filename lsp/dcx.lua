---@brief
---
--- https://github.com/lonhutt/dcx
---
--- `dcx`, a linter and language server for `devcontainer.json`.
---
--- Install a binary from the releases page (https://github.com/lonhutt/dcx/releases),
--- or with Bun: `bun add -g @craftbuild/dcx`.
---
--- Options go in `init_options`, the same as the VS Code extension's settings:
--- ```lua
--- vim.lsp.config('dcx', {
---   init_options = {
---     online = true, -- allow rules that query registries
---     configPath = '.dcx.yaml', -- an explicit config file
---     run = 'onSave', -- or 'onType' (default)
---   },
--- })
--- ```

---@type vim.lsp.Config
return {
  cmd = { 'dcx', 'serve', '--stdio' },
  filetypes = { 'json', 'jsonc' },
  root_dir = function(bufnr, on_dir)
    local path = vim.api.nvim_buf_get_name(bufnr)
    local name = vim.fs.basename(path)
    local dir = vim.fs.dirname(path)
    if name == '.devcontainer.json' then
      on_dir(vim.fs.root(bufnr, '.git') or dir)
    elseif name == 'devcontainer.json' then
      -- .devcontainer/devcontainer.json or .devcontainer/<name>/devcontainer.json
      local folder = vim.fs.find('.devcontainer', { path = dir, upward = true, type = 'directory', limit = 1 })[1]
      on_dir(vim.fs.root(bufnr, '.git') or (folder and vim.fs.dirname(folder)) or dir)
    end
  end,
}
