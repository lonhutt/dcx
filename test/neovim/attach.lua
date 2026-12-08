-- Opens DCX_FILE with lsp/dcx.lua enabled and prints what attached, as one JSON line.

local env = vim.env
vim.opt.runtimepath:prepend(env.DCX_REPO)

local file = env.DCX_FILE
if env.DCX_FILETYPE then
  vim.filetype.add({ filename = { [vim.fs.basename(file)] = env.DCX_FILETYPE } })
end

-- cwd at the checkout, or bun loads the fixture project's .env into the server
vim.lsp.config('dcx', { cmd = vim.json.decode(env.DCX_CMD), cmd_cwd = env.DCX_REPO })

-- the client starts asynchronously, so "no client yet" proves nothing; whether root_dir
-- called on_dir does, and it's decided by the time root_dir returns
local decided, root = false, nil
local root_dir = vim.lsp.config.dcx.root_dir
vim.lsp.config('dcx', {
  root_dir = function(bufnr, on_dir)
    root_dir(bufnr, function(dir)
      root = dir
      on_dir(dir)
    end)
    decided = true
  end,
})
vim.lsp.enable('dcx')
vim.cmd.edit(file)

vim.wait(10000, function()
  return decided
end)
if root then
  vim.wait(10000, function()
    return #vim.lsp.get_clients({ name = 'dcx', bufnr = 0 }) > 0
  end)
  if env.DCX_WAIT_DIAGNOSTICS == '1' then
    vim.wait(30000, function()
      return #vim.diagnostic.get(0) > 0
    end)
  end
end

local codes = {}
for _, d in ipairs(vim.diagnostic.get(0)) do
  table.insert(codes, d.code or vim.tbl_get(d, 'user_data', 'lsp', 'code'))
end

io.stdout:write(vim.json.encode({
  decided = decided,
  clients = #vim.lsp.get_clients({ name = 'dcx', bufnr = 0 }),
  root = root or vim.NIL,
  filetype = vim.bo.filetype,
  codes = codes,
}) .. '\n')
vim.cmd('qa!')
