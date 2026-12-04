// Quick offline self-test: builds a small messy folder, extracts and clusters it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extract, kindOf, extOf } from '../server/extract.js';
import { cluster } from '../server/cluster.js';
import { shutdownOcr } from '../server/ocr.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shamil-test-'));
const files = {
  'invoice_march.txt': 'Invoice #1042 Amount due 4500 INR. Payment to Stripe. Balance due by 30 March 2026. GST 18%.',
  'receipt-cafe.txt': 'Receipt. Total amount paid 320. Payment by UPI. Thank you. GST included.',
  'tax_2025.csv': 'month,amount,tax,gst\nJan,1000,180,180\nFeb,1200,216,216',
  'nda_vendor.txt': 'Non-disclosure agreement between the parties. Confidential information clause. Signature of witness.',
  'contract-lease.txt': 'Lease agreement. The parties hereby agree to the terms of this contract. Signature.',
  'homework_week3.txt': 'Assignment 3: Students must submit homework for class 7. Rubric and marks attached. Lesson syllabus.',
  'syllabus.md': 'Course syllabus. Semester plan, lecture schedule, exam and quiz dates for students.',
  'nasihat.txt': 'بسم الله الرحمن الرحيم. نصيحة مولانا سيدنا. الدعوة الهادية. صلوات الله عليه.',
  'risalah.txt': 'رسالة شريفة من سيدنا مولانا. الله سبحانه. الدعوة.',
};
for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), t);

const items = [];
for (const name of fs.readdirSync(dir)) {
  const p = path.join(dir, name);
  const ext = extOf(name);
  const ex = await extract({ path: p, name, ext, size: fs.statSync(p).size });
  items.push({ id: name, name, rel: name, ext, kind: kindOf(ext), text: ex.text, title: ex.title, script: ex.meta.script });
}
const r = cluster(items);
for (const p of r.pods) console.log(`■ ${p.name}\n   ${p.members.join(', ')}`);
await shutdownOcr();
fs.rmSync(dir, { recursive: true, force: true });
console.log(r.pods.length >= 2 ? '\nOK' : '\nFAIL: expected at least 2 groups');
process.exit(r.pods.length >= 2 ? 0 : 1);
