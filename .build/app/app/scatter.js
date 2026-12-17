'use strict'

const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom')
const validation = require('../shared/validation')

const MAX_SCATTER_BYTES = 24 * 1024 * 1024

function textOf (node) {
  return node && node.textContent != null ? String(node.textContent).trim() : ''
}

function childElements (node) {
  if (!node || !node.childNodes) return []
  return Array.from(node.childNodes).filter((child) => child.nodeType === 1)
}

function childText (node, tagName) {
  const target = String(tagName).toLowerCase()
  for (const child of childElements(node)) {
    const name = String(child.localName || child.nodeName || '').toLowerCase()
    if (name === target) return textOf(child)
  }
  return ''
}

function findFirst (doc, tagName) {
  const nodes = doc.getElementsByTagName(tagName)
  return nodes && nodes.length ? nodes[0] : null
}

function allPartitionNodes (doc) {
  /* Partition rows come in two shapes:
     - <partition> row elements (SPFT V1 XML and generated scatters, nested
       inside <partition_index> groups or <scatter>);
     - <partition_index name="SYSx"> holder elements that carry the row fields
       directly (the vendor download-agent flash-config XML that ships beside
       the scatter .txt in the firmware folder). */
  const result = []
  for (const node of Array.from(doc.getElementsByTagName('*'))) {
    const tag = String(node.localName || node.nodeName || '').toLowerCase()
    if (tag === 'partition') result.push(node)
    else if (tag === 'partition_index' && childText(node, 'partition_name')) result.push(node)
  }
  return result
}

/* XML node list for the partition table, as parseScatterFile and
   buildScatterFile must both use it. Dual-storage flash-config XMLs (an EMMC
   section followed by a UFS section) list every partition twice; like the TXT
   parser, only the first declared storage layout joins the table, and the
   copies are reported through meta.extraLayouts. */
function xmlPartitionNodes (doc) {
  const all = allPartitionNodes(doc)
  if (!all.length) return { nodes: all, layouts: [] }
  const groups = new Map()
  const layouts = []
  for (const node of all) {
    let holder = node.parentElement || node.parentNode
    let section = ''
    while (holder) {
      const tag = String(holder.localName || holder.nodeName || '').toLowerCase()
      if (tag === 'storage_type') {
        section = typeof holder.getAttribute === 'function' ? (holder.getAttribute('name') || '') : ''
        break
      }
      holder = holder.parentElement || holder.parentNode
    }
    const normal = validation.normalizeStorage(section) ||
      validation.normalizeStorage(childText(node, 'storage') || childText(node, 'storage_type'))
    if (normal && layouts.indexOf(normal) === -1) layouts.push(normal)
    groups.set(node, normal)
  }
  if (layouts.length < 2) return { nodes: all, layouts }
  const first = layouts[0]
  return {
    nodes: all.filter((node) => {
      const normal = groups.get(node)
      return !normal || normal === first
    }),
    layouts,
  }
}

function parseHex (value) {
  const text = String(value == null ? '' : value).trim()
  if (!text) return NaN
  if (/^0x[0-9a-f]+$/i.test(text)) return Number.parseInt(text.slice(2), 16)
  if (/^[0-9]+$/.test(text)) return Number(text)
  return Number.NaN
}

function findNestedScatter (doc) {
  for (const tag of ['scatter', 'Scatter']) {
    const nodes = doc.getElementsByTagName(tag)
    for (const node of Array.from(nodes || [])) {
      if (node && node !== doc.documentElement) return node
    }
  }
  return null
}

function decodeScatterText (buffer) {
  if (!buffer || !buffer.length) return ''
  if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
    return buffer.slice(2).toString('utf16le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xFE && buffer[1] === 0xFF) {
    let swapped = Buffer.from(buffer.slice(2))
    if (swapped.length % 2 === 1) swapped = swapped.slice(0, -1)
    swapped.swap16()
    return swapped.toString('utf16le')
  }
  const utf8 = buffer.toString('utf8')
  const nulCount = (utf8.match(/\0/g) || []).length
  if (nulCount > 0 && nulCount / Math.max(1, utf8.length) > 0.15) {
    const utf16 = buffer.toString('utf16le').replace(/\0/g, '')
    if (utf16.includes('<')) return utf16
  }
  return utf8
}

function readXml (text, { fileSize = 0, base = '' } = {}) {
  const cleaned = String(text || '').replace(/^\uFEFF/, '').replace(/\0/g, '')
  const firstTag = cleaned.indexOf('<')
  if (firstTag < 0) {
    const sizeText = fileSize > 0 ? ` (${fileSize} bytes)` : ' (empty)'
    throw new Error(`The file contains no XML markup${sizeText}. This is not a MediaTek scatter file; select the scatter .txt that came with the firmware.`)
  }
  let source = firstTag > 0 ? cleaned.slice(firstTag) : cleaned
  /* Wrapped-scatter containers (root element around a full embedded scatter
     document) often repeat the <?xml …?> declaration inside the file; every
     declaration after the leading one is stripped so the parser sees one
     well-formed document. */
  const leading = source.match(/^<\?xml[\s\S]*?\?>/i)
  if (leading) {
    source = leading[0] + source.slice(leading[0].length).replace(/<\?xml[\s\S]*?\?>/gi, '')
  } else {
    source = source.replace(/<\?xml[\s\S]*?\?>/gi, '')
  }
  let parserError = ''
  const parser = new DOMParser({
    onError: (level, message) => {
      if (level === 'error' || level === 'fatalError') parserError += `${message}\n`
    },
  })
  let doc
  try {
    doc = parser.parseFromString(source, 'text/xml')
  } catch (error) {
    const detail = String(error && error.message ? error.message : error).replace(/\s+/g, ' ').trim()
    throw new Error(`The scatter file is not well-formed XML${detail ? `: ${detail}` : '.'} It may be truncated or saved in an unsupported encoding.`)
  }
  let root = doc.documentElement
  if (!root) {
    const sizeText = fileSize > 0 ? ` (${fileSize} bytes)` : ''
    throw new Error(`The file contains no XML document${sizeText}. It may be empty, truncated or saved in an unsupported encoding.`)
  }
  const rootName = String(root.localName || root.nodeName || '').toLowerCase()
  if (rootName === 'parsererror') {
    const detail = (parserError || textOf(root)).split(/\r?\n/).map((line) => line.trim()).find(Boolean) || ''
    throw new Error(`The scatter file is not well-formed XML${detail ? `: ${detail}` : '.'}`)
  }
  let wrapped = false
  if (rootName !== 'scatter') {
    const nested = findNestedScatter(doc)
    if (nested) {
      root = nested
      wrapped = true
    } else if (!allPartitionNodes(doc).length) {
      /* No <scatter> table anywhere and no partition rows under the root:
         the file is a container (typically the download-agent flash config
         twin of the scatter) without anything this tool can flash. */
      const flashHint = /flash|download|agent/i.test(String(base))
        ? ' This file looks like the download-agent flash config (flash.xml), not the scatter — select the MT…_Android_scatter.txt file instead.'
        : ' Select the MediaTek scatter .txt from the firmware folder.'
      throw new Error(`Unsupported scatter schema: root element is <${rootName || 'unknown'}> and no nested <scatter> table was found.${flashHint}`)
    }
    /* else: a container root (e.g. <root>) that directly carries the
       partition table is accepted below, like SP Flash Tool does. */
  }
  if (parserError && !allPartitionNodes(doc).length) {
    throw new Error(`The scatter could not be parsed: ${parserError.split('\n')[0]}`)
  }
  return { doc, root, rootName, wrapped }
}

async function statFile (filePath) {
  try {
    const stat = await fsp.stat(filePath)
    return { exists: true, size: stat.size, dir: stat.isDirectory() }
  } catch {
    return { exists: false, size: 0, dir: false }
  }
}

function buildScatterResult (resolved, directory, formatLabel, entries, generalMeta = {}) {
  const storages = validation.sortStorages(entries.map((entry) => entry.storage))
  const counts = {}
  for (const entry of entries) {
    counts[entry.storage] = (counts[entry.storage] || 0) + 1
  }
  const issues = validation.validateScatterEntries(entries)
  const summary = validation.summarizeIssues(issues)
  return {
    path: resolved,
    directory,
    format: formatLabel,
    entries,
    issues,
    summary,
    meta: {
      platform: generalMeta.platform || 'N/A',
      project: generalMeta.project || 'N/A',
      storage: storages.length > 1 ? 'MIXED' : (storages[0] || generalMeta.storage || 'N/A'),
      storages,
      counts,
      count: entries.length,
      downloadable: entries.filter((entry) => entry.download).length,
      flashable: entries.filter((entry) => entry.flashable && entry.exists).length,
      preloaderCount: entries.filter((entry) => entry.isPreloader).length,
      missing: entries.filter((entry) => entry.download && !entry.exists).length,
      bootChannel: generalMeta.bootChannel || 'N/A',
      extraLayouts: (generalMeta.extraLayouts || []),
      layout: generalMeta.storage || 'N/A',
      parsedAt: Date.now(),
    },
  }
}

/* Standard SP Flash Tool text scatter (- general: MT…, partition_index: SYS0,
   partition_name: …, file_name: …, is_download: …). Blocks start with "- ",
   keys are "key: value"; some rows carry a numeric sub-index ("0: key: value").
   Vendors sometimes ship several complete layouts in one file ("EMMC Layout
   Setting" followed by "UFS Layout Setting"), each opened by its own
   "- storage_type: X" row. Every partition row is tagged with its layout so
   entriesFromTextScatter can keep only the first declared layout — the same
   rule SP Flash Tool applies — instead of listing every partition twice. */
function parseTextScatterBlocks (text) {
  const header = { platform: '', project: '', storage: '', bootChannel: '' }
  const layouts = []
  const blocks = []
  let current = null
  let sectionStorage = ''
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = String(rawLine || '').replace(/\uFEFF/g, '').trim()
    if (!line) continue
    if (line.startsWith('#') || line.startsWith('//')) continue
    if (/^-+$/.test(line)) continue
    if (line.startsWith('- ')) {
      current = {}
      const rest = line.slice(2)
      const storageType = rest.match(/^storage(?:_type)?\s*[:=]\s*([A-Za-z0-9_]+)/i)
      if (storageType && storageType[1]) {
        sectionStorage = storageType[1].trim()
        if (!header.storage) header.storage = sectionStorage
        if (!layouts.includes(sectionStorage)) layouts.push(sectionStorage)
      }
      blocks.push(current)
      continue
    }
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    if (!current) { current = {}; blocks.push(current) }
    let key = line.slice(0, colon).trim().toLowerCase()
    let value = line.slice(colon + 1).trim()
    if (/^(?:\d+|sys\d+|boot\d+)$/i.test(key)) {
      const inner = value
      const nested = inner.indexOf(':')
      if (nested > 0) {
        key = inner.slice(0, nested).trim().toLowerCase()
        value = inner.slice(nested + 1).trim()
      }
    }
    if (!key) continue
    if (key === 'platform') header.platform = value || header.platform
    if (key === 'project' || key === 'project_id' || key === 'prj_name') header.project = value || header.project
    if (key === 'boot_channel') header.bootChannel = header.bootChannel || value
    if (!current.__section && sectionStorage) current.__section = sectionStorage
    current[key] = value
  }
  return { blocks, header, layouts }
}

function textBlockValue (block, keys) {
  for (const key of keys) {
    const value = block[key]
    if (value != null && String(value).trim()) return String(value).trim()
  }
  return ''
}

async function entriesFromTextScatter (blocks, directory, declaredStorage = '') {
  const entries = []
  const firstLayout = validation.normalizeStorage(declaredStorage)
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]
    if (!block || !Object.keys(block).length) continue
    // Keep only the first declared vendor layout: a dual-layout scatter lists
    // every partition twice and the second copy must never join the write plan.
    if (firstLayout && block.__section) {
      const section = validation.normalizeStorage(block.__section)
      if (section && section !== firstLayout) continue
    }
    const name = textBlockValue(block, ['partition_name', 'name'])
    const fileName = textBlockValue(block, ['file_name', 'filename'])
    if (!name && !fileName) continue
    if (!name) throw new Error(`Partition entry ${index + 1} has no partition_name. The scatter may be truncated or from another firmware format.`)
    const filePath = fileName ? path.resolve(directory, fileName) : ''
    const storageText = textBlockValue(block, ['storage', 'storage_type'])
    const region = textBlockValue(block, ['region'])
    const type = textBlockValue(block, ['type'])
    // The declared - storage_type row wins: vendor scatters describe UFS LBA
    // regions even in eMMC packages, so region names must not flip the media.
    const storage = validation.normalizeStorage(storageText) ||
      declaredStorage ||
      validation.normalizeStorage(region) ||
      validation.normalizeStorage(type) ||
      'EMMC'
    const startValue = textBlockValue(block, ['linear_start_addr', 'start_addr', 'physical_start_addr'])
    const physicalValue = textBlockValue(block, ['physical_start_addr'])
    const sizeValue = textBlockValue(block, ['partition_size', 'size'])
    const start = parseHex(startValue)
    const physicalStart = parseHex(physicalValue)
    const size = parseHex(sizeValue)
    const downloadField = textBlockValue(block, ['is_download', 'download'])
    const operation = textBlockValue(block, ['operation_type']).toUpperCase()
    const download = downloadField
      ? /^(true|1|yes)$/i.test(downloadField)
      : (operation ? operation !== 'REMOVE' : Boolean(fileName))
    const fileStat = filePath ? await statFile(filePath) : { exists: false, size: 0, dir: false }
    const isPreloader = /^preloader/i.test(name) || /preloader/i.test(fileName)

    entries.push({
      index: entries.length,
      id: textBlockValue(block, ['partition_index']) || `SYS${entries.length + 1}`,
      name,
      file: fileName,
      filePath,
      download,
      size: Number.isFinite(size) ? size : 0,
      start: Number.isFinite(start) ? start : 0,
      end: Number.isFinite(start) && Number.isFinite(size) ? start + size : 0,
      physicalStart: Number.isFinite(physicalStart) ? physicalStart : 0,
      type,
      region,
      storage,
      rootfs: textBlockValue(block, ['rootfs']),
      exists: fileStat.exists && !fileStat.dir,
      fileSize: fileStat.size,
      isPreloader,
      flashable: download && !isPreloader,
    })
  }
  return entries
}

async function parseScatterFile (filePath) {
  if (!filePath) throw new Error('No scatter file was selected.')
  const resolved = path.resolve(String(filePath))
  const stat = await statFile(resolved)
  if (!stat.exists) throw new Error(`Scatter file not found: ${resolved}`)
  if (stat.dir) throw new Error('The selected scatter path is a folder.')
  if (stat.size > MAX_SCATTER_BYTES) throw new Error('The scatter file is larger than 24 MB.')

  const raw = await fsp.readFile(resolved)
  if (!raw.length) {
    throw new Error(`The scatter file is empty (0 bytes): ${resolved}. Re-select the firmware scatter .txt file.`)
  }
  const text = decodeScatterText(raw)
  if (!String(text).replace(/^\uFEFF/, '').trim()) {
    throw new Error(`The scatter file contains no text (${raw.length} bytes): ${resolved}. It may be empty, truncated or not a scatter file.`)
  }
  const directory = path.dirname(resolved)

  // Text scatter first: the classic vendor scatter is not XML, and the
  // must-have check is "does it look like XML at all" (a '<' tag head).
  const probe = String(text).replace(/^\uFEFF/, '')
  const looksXml = /<[A-Za-z]/.test(probe.slice(0, 512))
  if (!looksXml) {
    const { blocks, header, layouts } = parseTextScatterBlocks(text)
    const firstLayout = validation.normalizeStorage(header.storage) || ''
    const entries = await entriesFromTextScatter(blocks, directory, firstLayout)
    if (!entries.length) {
      throw new Error('No downloadable partitions were found in this scatter file. Select the scatter .txt that came with the firmware.')
    }
    return buildScatterResult(resolved, directory, 'TXT', entries, {
      platform: header.platform,
      project: header.project,
      storage: firstLayout,
      bootChannel: header.bootChannel,
      extraLayouts: layouts.map((item) => validation.normalizeStorage(item)).filter((item, index, all) => item && item !== firstLayout && all.indexOf(item) === index),
    })
  }

  const { doc, root } = readXml(text, { fileSize: raw.length, base: path.basename(resolved) })
  const layoutInfo = xmlPartitionNodes(doc)
  const nodes = layoutInfo.nodes
  if (!nodes.length) throw new Error('No partition entries were found. This is not a compatible MediaTek scatter file; select the scatter .txt from the firmware folder.')

  const general = findFirst(doc, 'general')
  const storageTypeNode = findFirst(doc, 'storage_type')
  const storageAttr = storageTypeNode && typeof storageTypeNode.getAttribute === 'function'
    ? storageTypeNode.getAttribute('name')
    : ''
  const deepText = (doc, tag) => {
    const node = findFirst(doc, tag)
    return node ? textOf(node) : ''
  }
  const generalStorage = validation.normalizeStorage(childText(general, 'storage') || childText(general, 'storage_type')) ||
    validation.normalizeStorage(storageAttr) ||
    'EMMC'

  const entries = []
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]
    const name = childText(node, 'partition_name')
    if (!name) throw new Error(`Partition entry ${index + 1} has no <partition_name>.`)
    const fileName = childText(node, 'file_name')
    const filePath = fileName ? path.resolve(directory, fileName) : ''
    const storageText = childText(node, 'storage') || childText(node, 'storage_type')
    const region = childText(node, 'region')
    const storage = validation.normalizeStorage(storageText) ||
      validation.normalizeStorage(region) ||
      generalStorage ||
      'EMMC'
    const startValue = childText(node, 'linear_start_addr') || childText(node, 'start_addr') || childText(node, 'physical_start_addr')
    const physicalValue = childText(node, 'physical_start_addr')
    const sizeValue = childText(node, 'partition_size')
    const start = parseHex(startValue)
    const physicalStart = parseHex(physicalValue)
    const size = parseHex(sizeValue)
    const downloadField = childText(node, 'is_download')
    const operation = childText(node, 'operation_type').toUpperCase()
    const download = downloadField
      ? /^(true|1|yes)$/i.test(downloadField)
      : (operation ? operation !== 'REMOVE' : Boolean(fileName))
    const fileStat = filePath ? await statFile(filePath) : { exists: false, size: 0, dir: false }
    const isPreloader = /^preloader/i.test(name) || /preloader/i.test(fileName)

    entries.push({
      index,
      id: childText(node, 'partition_index') ||
        (typeof node.getAttribute === 'function' ? node.getAttribute('name') : '') ||
        `SYS${index + 1}`,
      name,
      file: fileName,
      filePath,
      download,
      size: Number.isFinite(size) ? size : 0,
      start: Number.isFinite(start) ? start : 0,
      end: Number.isFinite(start) && Number.isFinite(size) ? start + size : 0,
      physicalStart: Number.isFinite(physicalStart) ? physicalStart : 0,
      type: childText(node, 'type'),
      region,
      storage,
      rootfs: childText(node, 'rootfs'),
      exists: fileStat.exists && !fileStat.dir,
      fileSize: fileStat.size,
      isPreloader,
      flashable: download && !isPreloader,
    })
  }

  return buildScatterResult(resolved, directory, 'XML', entries, {
    platform: childText(general, 'platform') || deepText(doc, 'platform') || childText(root, 'platform'),
    project: childText(general, 'project') || deepText(doc, 'project') || childText(root, 'project'),
    storage: generalStorage,
    bootChannel: childText(general, 'boot_channel') || deepText(doc, 'boot_channel'),
    extraLayouts: layoutInfo.layouts.filter((item, index, all) =>
      item && item !== layoutInfo.layouts[0] && all.indexOf(item) === index),
  })
}

function storageGeneralValue (storage) {
  const value = validation.normalizeStorage(storage)
  return value ? `HW_STORAGE_${value}` : 'HW_STORAGE_EMMC'
}

function setChildText (doc, parent, tagName, value) {
  for (const child of childElements(parent)) {
    if (String(child.localName || child.nodeName).toLowerCase() === tagName.toLowerCase()) {
      child.textContent = value
      return child
    }
  }
  const element = doc.createElement(tagName)
  element.textContent = value
  parent.appendChild(element)
  return element
}

function createGeneral (doc, parsed, forceStorage) {
  const general = doc.createElement('general')
  setChildText(doc, general, 'platform', parsed.meta.platform === 'N/A' ? 'MTK' : parsed.meta.platform)
  setChildText(doc, general, 'project', parsed.meta.project === 'N/A' ? 'shelby' : parsed.meta.project)
  setChildText(doc, general, 'storage', storageGeneralValue(forceStorage || (parsed.meta.storage === 'MIXED' ? 'EMMC' : parsed.meta.storage)))
  setChildText(doc, general, 'boot_channel', parsed.meta.bootChannel === 'N/A' ? 'BROM' : parsed.meta.bootChannel)
  return general
}

/* Text-scatter sources have no XML nodes to clone: the generated trimmed
   scatter builds each <partition> row straight from the parsed entry. */
function createPartitionNode (doc, entry) {
  const node = doc.createElement('partition')
  if (!entry) return node
  const hex = (value) => `0x${Number(value || 0).toString(16)}`
  const fields = {
    partition_index: entry.id || '',
    partition_name: entry.name,
    file_name: entry.filePath || entry.file || '',
    is_download: 'true',
    type: entry.type || '',
    linear_start_addr: hex(entry.start),
    physical_start_addr: hex(entry.physicalStart),
    partition_size: hex(entry.size),
    region: entry.region || '',
    storage: storageGeneralValue(entry.storage),
    operation_type: 'UPDATE',
  }
  for (const [key, value] of Object.entries(fields)) setChildText(doc, node, key, String(value))
  return node
}

async function buildScatterFile ({ sourcePath, selectedIndexes, forceStorage, destinationPath, absolutePaths = false }) {
  if (!sourcePath) throw new Error('No source scatter was selected.')
  if (!Array.isArray(selectedIndexes) || !selectedIndexes.length) throw new Error('No partitions were selected.')
  if (!destinationPath) throw new Error('No destination was supplied for the generated scatter.')

  const resolvedSource = path.resolve(String(sourcePath))
  const parsed = await parseScatterFile(resolvedSource)
  const selected = new Set(selectedIndexes.map((value) => Number(value)))
  const raw = await fsp.readFile(resolvedSource)
  const sourceText = decodeScatterText(raw)
  const sourceIsXml = /<[A-Za-z]/.test(String(sourceText).replace(/^\uFEFF/, '').slice(0, 512))
  let sourceNodes = null
  let sourceDoc = null
  if (sourceIsXml) {
    const xml = readXml(sourceText, { fileSize: raw.length, base: path.basename(resolvedSource) })
    sourceDoc = xml.doc
    /* Same dual-layout filter as the parser so selectedIndexes address the
       same row the partition table showed. */
    sourceNodes = xmlPartitionNodes(sourceDoc).nodes
  }
  const selectedNodes = sourceNodes
    ? sourceNodes.filter((_node, index) => selected.has(index))
    : parsed.entries.filter((entry) => selected.has(entry.index))
  if (!selectedNodes.length) throw new Error('The selected partitions are not present in the scatter.')

  const doc = new DOMParser().parseFromString('<?xml version="1.0" encoding="UTF-8"?><scatter></scatter>', 'text/xml')
  const root = doc.documentElement
  const sourceGeneral = sourceDoc ? findFirst(sourceDoc, 'general') : null
  if (sourceGeneral) {
    root.appendChild(doc.importNode(sourceGeneral, true))
  } else {
    root.appendChild(createGeneral(doc, parsed, forceStorage))
  }

  const general = findFirst(doc, 'general')
  const selectedStorages = validation.sortStorages(
    parsed.entries.filter((entry) => selected.has(entry.index)).map((entry) => entry.storage)
  )
  const medium = validation.normalizeStorage(forceStorage) ||
    (selectedStorages.length === 1 ? selectedStorages[0] : '')
  if (general && medium) {
    setChildText(doc, general, 'storage', storageGeneralValue(medium))
    for (const child of childElements(general)) {
      if (String(child.localName || child.nodeName).toLowerCase() === 'storage_type') child.textContent = medium
    }
  }

  const indexNode = doc.createElement('partition_index')
  const list = selectedIndexes.slice().sort((left, right) => left - right)
  for (const index of list) {
    const sourceNode = sourceNodes ? sourceNodes[index] : null
    const clone = sourceNode
      ? doc.importNode(sourceNode, true)
      : createPartitionNode(doc, parsed.entries[index])
    setChildText(doc, clone, 'is_download', 'true')
    if (medium) {
      setChildText(doc, clone, 'storage', storageGeneralValue(medium))
      for (const child of childElements(clone)) {
        if (String(child.localName || child.nodeName).toLowerCase() === 'storage_type') child.textContent = medium
      }
    }
    if (absolutePaths) {
      const entry = parsed.entries[index]
      if (entry && entry.filePath) setChildText(doc, clone, 'file_name', entry.filePath)
    }
    indexNode.appendChild(clone)
  }
  if (!indexNode.childNodes.length) throw new Error('The generated scatter contains no partitions.')
  root.appendChild(indexNode)

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}\n`
  await fsp.mkdir(path.dirname(destinationPath), { recursive: true })
  await fsp.writeFile(destinationPath, xml, 'utf8')
  return { path: path.resolve(destinationPath), selectedCount: list.length, bytes: Buffer.byteLength(xml) }
}

module.exports = { parseScatterFile, buildScatterFile }
