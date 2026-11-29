param(
  [switch]$Full
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

function Invoke-Graphify {
  param([string[]]$GraphifyArgs)
  & graphify @GraphifyArgs
  if ($LASTEXITCODE -ne 0) {
    throw "graphify $($GraphifyArgs -join ' ') failed with exit code $LASTEXITCODE"
  }
}

try {
  if (-not (Get-Command graphify -ErrorAction SilentlyContinue)) {
    throw "graphify not found. Install with: uv tool install graphifyy"
  }

  New-Item -ItemType Directory -Force -Path 'graphify-out' | Out-Null
  Copy-Item 'docs/graphify/labels.json' 'graphify-out/.graphify_labels.json' -Force

  if ($Full -or -not (Test-Path 'graphify-out/graph.json')) {
    Invoke-Graphify @('extract', '.', '--code-only')
  } else {
    Invoke-Graphify @('update', '.')
  }

  Invoke-Graphify @('cluster-only', '.')
  Invoke-Graphify @('export', 'callflow-html', '.', '--sections', 'docs/graphify/sections.json', '--lang', 'zh-CN')
  Invoke-Graphify @('export', 'wiki', '.')
  Invoke-Graphify @('tree', '--label', 'LabFlow')
  Invoke-Graphify @('god-nodes', '--top', '20')

  Write-Host ''
  Write-Host 'Artifacts:'
  Write-Host '  graphify-out/wiki/index.md      agent entry point'
  Write-Host '  graphify-out/GRAPH_REPORT.md    communities, god nodes, gaps'
  Write-Host '  graphify-out/graph.html         interactive graph'
  Write-Host '  graphify-out/*-callflow.html    architecture/call-flow diagrams'
  Write-Host '  graphify-out/GRAPH_TREE.html    collapsible file/symbol tree'
} finally {
  Pop-Location
}
