import 'dart:convert';
import 'dart:math';

import 'package:sqlite3/sqlite3.dart';

import 'models.dart';

String randomToken([int bytes = 24]) {
  final r = Random.secure();
  return base64Url
      .encode(List<int>.generate(bytes, (_) => r.nextInt(256)))
      .replaceAll('=', '');
}

/// All document details live in one SQLite file inside the library folder.
class AppDb {
  AppDb._(this._db);
  final Database _db;

  static AppDb open(String path) {
    final a = AppDb._(sqlite3.open(path));
    a._migrate();
    return a;
  }

  static const _ftsCols = 'title, tags, notes, mauze, original_name';
  static const _newVals = 'new.title, new.tags, new.notes, new.mauze, new.original_name';
  static const _oldVals = 'old.title, old.tags, old.notes, old.mauze, old.original_name';

  void _migrate() {
    final stmts = [
      'PRAGMA journal_mode=WAL',
      '''CREATE TABLE IF NOT EXISTS docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Draft',
        language TEXT NOT NULL DEFAULT '',
        hijri_date TEXT NOT NULL DEFAULT '',
        mauze TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        file_path TEXT NOT NULL,
        original_name TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL,
        updated_at TEXT NOT NULL)''',
      '''CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
        $_ftsCols, content='docs', content_rowid='id', tokenize='unicode61')''',
      '''CREATE TRIGGER IF NOT EXISTS docs_ai AFTER INSERT ON docs BEGIN
        INSERT INTO docs_fts(rowid, $_ftsCols) VALUES (new.id, $_newVals);
      END''',
      '''CREATE TRIGGER IF NOT EXISTS docs_ad AFTER DELETE ON docs BEGIN
        INSERT INTO docs_fts(docs_fts, rowid, $_ftsCols) VALUES ('delete', old.id, $_oldVals);
      END''',
      '''CREATE TRIGGER IF NOT EXISTS docs_au AFTER UPDATE ON docs BEGIN
        INSERT INTO docs_fts(docs_fts, rowid, $_ftsCols) VALUES ('delete', old.id, $_oldVals);
        INSERT INTO docs_fts(rowid, $_ftsCols) VALUES (new.id, $_newVals);
      END''',
      '''CREATE TABLE IF NOT EXISTS shares (
        token TEXT PRIMARY KEY,
        doc_id INTEGER NOT NULL,
        expires_at TEXT NOT NULL)''',
      'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    ];
    for (final s in stmts) {
      _db.execute(s);
    }
  }

  int insert(Doc d) {
    _db.execute(
      '''INSERT INTO docs (title, category, status, language, hijri_date, mauze, tags, notes,
         file_path, original_name, size_bytes, added_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)''',
      [
        d.title, d.category, d.status, d.language, d.hijriDate, d.mauze, d.tags, d.notes,
        d.filePath, d.originalName, d.sizeBytes,
        d.addedAt.toIso8601String(), DateTime.now().toIso8601String(),
      ],
    );
    return _db.lastInsertRowId;
  }

  void update(Doc d) {
    _db.execute(
      '''UPDATE docs SET title=?, category=?, status=?, language=?, hijri_date=?, mauze=?,
         tags=?, notes=?, file_path=?, updated_at=? WHERE id=?''',
      [
        d.title, d.category, d.status, d.language, d.hijriDate, d.mauze,
        d.tags, d.notes, d.filePath, DateTime.now().toIso8601String(), d.id,
      ],
    );
  }

  void delete(int id) {
    _db.execute('DELETE FROM shares WHERE doc_id = ?', [id]);
    _db.execute('DELETE FROM docs WHERE id = ?', [id]);
  }

  Doc? byId(int id) {
    final r = _db.select('SELECT * FROM docs WHERE id = ?', [id]);
    return r.isEmpty ? null : Doc.fromRow(r.first);
  }

  List<Doc> search({String query = '', String? category, String? status, int limit = 500}) {
    final where = <String>[];
    final args = <Object?>[];
    var from = 'docs';
    final fts = _ftsQuery(query);
    if (fts != null) {
      from = 'docs JOIN docs_fts ON docs_fts.rowid = docs.id';
      where.add('docs_fts MATCH ?');
      args.add(fts);
    }
    if (category != null) {
      where.add('docs.category = ?');
      args.add(category);
    }
    if (status != null) {
      where.add('docs.status = ?');
      args.add(status);
    }
    final whereSql = where.isEmpty ? '' : 'WHERE ${where.join(' AND ')}';
    final sql = 'SELECT docs.* FROM $from $whereSql ORDER BY docs.updated_at DESC LIMIT $limit';
    return _db.select(sql, args).map(Doc.fromRow).toList();
  }

  /// Every word must match the start of a word (prefix search), in any field.
  static String? _ftsQuery(String q) {
    final words = q.trim().split(RegExp(r'\s+')).where((w) => w.isNotEmpty);
    if (words.isEmpty) return null;
    return words.map((w) => '"${w.replaceAll('"', '""')}"*').join(' ');
  }

  Map<String, int> countBy(String column) {
    if (column != 'category' && column != 'status') throw ArgumentError(column);
    final rows = _db.select('SELECT $column AS k, COUNT(*) AS n FROM docs GROUP BY $column');
    return {for (final r in rows) r['k'] as String: r['n'] as int};
  }

  int get total => _db.select('SELECT COUNT(*) AS n FROM docs').first['n'] as int;

  String? setting(String key) {
    final r = _db.select('SELECT value FROM settings WHERE key = ?', [key]);
    return r.isEmpty ? null : r.first['value'] as String;
  }

  void setSetting(String key, String value) {
    _db.execute(
      'INSERT INTO settings (key, value) VALUES (?, ?) '
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value],
    );
  }

  String createShare(int docId, Duration ttl) {
    final token = randomToken();
    final expires = DateTime.now().toUtc().add(ttl).toIso8601String();
    _db.execute('INSERT INTO shares (token, doc_id, expires_at) VALUES (?, ?, ?)',
        [token, docId, expires]);
    return token;
  }

  Doc? docForShare(String token) {
    final now = DateTime.now().toUtc().toIso8601String();
    final r = _db.select(
      'SELECT docs.* FROM shares JOIN docs ON docs.id = shares.doc_id '
      'WHERE shares.token = ? AND shares.expires_at > ?',
      [token, now],
    );
    return r.isEmpty ? null : Doc.fromRow(r.first);
  }

  /// Flush pending writes into the main file before a backup.
  void checkpoint() => _db.execute('PRAGMA wal_checkpoint(TRUNCATE)');
}
