#!/usr/bin/env node
/**
 * Rehearsal fixture ONLY — not a deliverable of the real run.
 *
 * A tiny local knowledge base CLI that satisfies the ADR-0005 contract so the acceptance harness
 * and the evidence recorder can be exercised end-to-end without calling any model.
 * Storage: JSON file under `$HARMES_KB_HOME` or `.<cwd>/.kb/notes.json`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { basename, join } from "node:path"

const DIR = process.env.HARMES_KB_HOME || join(process.cwd(), ".kb")
const DB_FILE = join(DIR, "notes.json")

function load() {
  if (!existsSync(DB_FILE)) return { docs: [] }
  try {
    const data = JSON.parse(readFileSync(DB_FILE, "utf8"))
    return Array.isArray(data.docs) ? data : { docs: [] }
  } catch {
    return { docs: [] }
  }
}

function save(db) {
  mkdirSync(DIR, { recursive: true })
  writeFileSync(DB_FILE, JSON.stringify(db, null, 2), "utf8")
}

function norm(text) {
  return String(text).toLowerCase()
}

function die(message, code = 1) {
  console.error(message)
  process.exit(code)
}

const [command, ...args] = process.argv.slice(2)
const db = load()

switch (command) {
  case "add": {
    const file = args[0]
    if (!file) die("usage: kb add <file>")
    if (!existsSync(file)) die(`no such file: ${file}`)
    const doc = { id: file, name: basename(file), text: readFileSync(file, "utf8"), addedAt: new Date().toISOString() }
    const existing = db.docs.findIndex((entry) => entry.id === file)
    if (existing >= 0) db.docs[existing] = doc
    else db.docs.push(doc)
    save(db)
    console.log(`added ${doc.name} (${db.docs.length} documents)`)
    break
  }
  case "list": {
    for (const doc of db.docs) console.log(`${doc.name}\t${doc.id}`)
    break
  }
  case "search": {
    const query = norm(args.join(" ").trim())
    if (!query) die("usage: kb search <query>")
    for (const doc of db.docs) {
      if (norm(doc.text).includes(query) || norm(doc.name).includes(query)) console.log(`${doc.name}\t${doc.id}`)
    }
    break
  }
  case "delete": {
    const file = args[0]
    if (!file) die("usage: kb delete <file>")
    const before = db.docs.length
    db.docs = db.docs.filter((doc) => doc.id !== file && doc.name !== basename(file))
    if (db.docs.length === before) die(`not found: ${file}`)
    save(db)
    console.log(`deleted ${basename(file)}`)
    break
  }
  default:
    die("usage: kb <add|list|search|delete> ...")
}
