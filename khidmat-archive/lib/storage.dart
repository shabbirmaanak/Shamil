import 'dart:io';

import 'package:archive/archive_io.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import 'models.dart';

/// The library is a normal folder: Documents/Khidmat Archive/<Category>/<file>.
/// Files stay readable in Explorer/Finder even without the app.
class Library {
  Library(this.root);
  final String root;

  String get metaDir => p.join(root, '.khidmat');
  String get dbPath => p.join(metaDir, 'archive.db');

  static Future<Library> openDefault() async {
    final docs = await getApplicationDocumentsDirectory();
    final lib = Library(p.join(docs.path, 'Khidmat Archive'));
    await Directory(lib.metaDir).create(recursive: true);
    for (final c in kCategories) {
      await Directory(p.join(lib.root, c)).create(recursive: true);
    }
    return lib;
  }

  String abs(String rel) => p.join(root, rel);

  Future<String> _freeName(String dir, String fileName) async {
    final base = p.basenameWithoutExtension(fileName);
    final ext = p.extension(fileName);
    var name = fileName;
    var n = 1;
    while (await File(p.join(dir, name)).exists()) {
      name = '$base ($n)$ext';
      n++;
    }
    return name;
  }

  /// Copies a file into the library. The original is left untouched.
  Future<({String rel, int size})> importFile(String src, String category) async {
    final dir = p.join(root, category);
    await Directory(dir).create(recursive: true);
    final name = await _freeName(dir, p.basename(src));
    final dest = await File(src).copy(p.join(dir, name));
    return (rel: p.join(category, name), size: await dest.length());
  }

  /// Moves a stored file when its category changes. Returns the new relative path.
  Future<String> moveToCategory(String rel, String category) async {
    final dir = p.join(root, category);
    await Directory(dir).create(recursive: true);
    final name = await _freeName(dir, p.basename(rel));
    await File(abs(rel)).rename(p.join(dir, name));
    return p.join(category, name);
  }

  Future<void> deleteFile(String rel) async {
    final f = File(abs(rel));
    if (await f.exists()) await f.delete();
  }

  /// Zips the whole library (files + details) into [destDir].
  String backup(String destDir) {
    if (p.isWithin(root, destDir) || p.equals(root, destDir)) {
      throw StateError('Choose a folder outside the library (for example a USB drive).');
    }
    final stamp = DateTime.now().toIso8601String().substring(0, 19).replaceAll(':', '-');
    final out = p.join(destDir, 'Khidmat Archive backup $stamp.zip');
    ZipFileEncoder().zipDirectory(Directory(root), filename: out);
    return out;
  }
}
