import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path/path.dart' as p;
import 'package:url_launcher/url_launcher.dart';

import '../models.dart';
import '../server.dart';
import '../services.dart';
import '../ui_utils.dart';
import 'doc_form.dart';
import 'settings_screen.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  String? _category;
  String? _status;
  String _query = '';
  List<Doc> _docs = [];
  Map<String, int> _catCounts = {};
  Map<String, int> _statusCounts = {};
  int _total = 0;
  bool _dragging = false;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() {
    final db = services.db;
    setState(() {
      _docs = db.search(query: _query, category: _category, status: _status);
      _catCounts = db.countBy('category');
      _statusCounts = db.countBy('status');
      _total = db.total;
    });
  }

  void _snack(String m) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));
  }

  Future<void> _pickAndAdd() async {
    final r = await FilePicker.platform.pickFiles(allowMultiple: true);
    if (r == null) return;
    await _addFiles(r.files.map((f) => f.path).whereType<String>().toList());
  }

  Future<void> _addFiles(List<String> paths) async {
    if (paths.isEmpty || !mounted) return;
    final draft = Doc(
      title: paths.length == 1 ? p.basenameWithoutExtension(paths.first) : '',
      category: _category ?? 'Other',
      status: _status ?? 'Draft',
    );
    final d = await showDialog<Doc>(
      context: context,
      builder: (_) => DocForm(initial: draft, fileCount: paths.length),
    );
    if (d == null) return;
    for (final src in paths) {
      final stored = await services.lib.importFile(src, d.category);
      services.db.insert(Doc(
        title: paths.length == 1 ? d.title : p.basenameWithoutExtension(src),
        category: d.category,
        status: d.status,
        language: d.language,
        hijriDate: d.hijriDate,
        mauze: d.mauze,
        tags: d.tags,
        notes: d.notes,
        filePath: stored.rel,
        originalName: p.basename(src),
        sizeBytes: stored.size,
      ));
    }
    _reload();
    _snack(paths.length == 1 ? 'Document added' : '${paths.length} documents added');
  }

  Future<void> _edit(Doc d) async {
    final r = await showDialog<Doc>(context: context, builder: (_) => DocForm(initial: d));
    if (r == null) return;
    if (r.category != d.category) {
      r.filePath = await services.lib.moveToCategory(d.filePath, r.category);
    }
    services.db.update(r);
    _reload();
  }

  Future<void> _open(Doc d) async {
    final ok = await launchUrl(Uri.file(services.lib.abs(d.filePath)));
    if (!ok) _snack('Could not open the file.');
  }

  Future<void> _share(Doc d) async {
    if (!services.server.running) {
      _snack('Turn on Phone access in Settings first.');
      return;
    }
    final days = await showDialog<int>(
      context: context,
      builder: (c) => SimpleDialog(
        title: const Text('Share link valid for'),
        children: [
          for (final n in [1, 7, 30])
            SimpleDialogOption(
              onPressed: () => Navigator.pop(c, n),
              child: Text(n == 1 ? '1 day' : '$n days'),
            ),
        ],
      ),
    );
    if (days == null) return;
    final token = services.db.createShare(d.id!, Duration(days: days));
    final ip = await PhoneServer.lanAddress() ?? 'localhost';
    final url = 'http://$ip:${PhoneServer.port}/s/$token';
    await Clipboard.setData(ClipboardData(text: url));
    _snack('Link copied: $url');
  }

  Future<void> _delete(Doc d) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Delete document?'),
        content: Text('"${d.title}" and its file will be removed from the archive.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Delete')),
        ],
      ),
    );
    if (ok != true) return;
    await services.lib.deleteFile(d.filePath);
    services.db.delete(d.id!);
    _reload();
  }

  Widget _navItem(String label, IconData icon,
      {bool selected = false, int? count, required VoidCallback onTap}) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 1),
      child: ListTile(
        dense: true,
        selected: selected,
        selectedTileColor: Theme.of(context).colorScheme.secondaryContainer,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
        leading: Icon(icon, size: 20),
        title: Text(label),
        trailing: count == null ? null : Text('$count'),
        onTap: onTap,
      ),
    );
  }

  Widget _label(String s) => Padding(
        padding: const EdgeInsets.fromLTRB(24, 16, 16, 6),
        child: Text(s.toUpperCase(),
            style: Theme.of(context).textTheme.labelSmall?.copyWith(letterSpacing: 1)),
      );

  Widget _sidebar() {
    final cs = Theme.of(context).colorScheme;
    return Container(
      width: 250,
      color: cs.surfaceContainerLow,
      child: ListView(
        padding: const EdgeInsets.symmetric(vertical: 12),
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(24, 8, 16, 12),
            child: Text('Khidmat Archive', style: Theme.of(context).textTheme.titleLarge),
          ),
          _navItem('All documents', Icons.folder_copy_outlined,
              selected: _category == null && _status == null, count: _total, onTap: () {
            _category = null;
            _status = null;
            _reload();
          }),
          _label('Categories'),
          for (final c in kCategories)
            _navItem(c, Icons.description_outlined,
                selected: _category == c, count: _catCounts[c] ?? 0, onTap: () {
              _category = _category == c ? null : c;
              _reload();
            }),
          _label('Status'),
          for (final s in kStatuses)
            _navItem(s, statusIcon(s),
                selected: _status == s, count: _statusCounts[s] ?? 0, onTap: () {
              _status = _status == s ? null : s;
              _reload();
            }),
          const Divider(height: 24),
          _navItem('Settings', Icons.settings_outlined, onTap: () async {
            await Navigator.push(
                context, MaterialPageRoute(builder: (_) => const SettingsScreen()));
            _reload();
          }),
        ],
      ),
    );
  }

  Widget _tile(Doc d) {
    final meta = [d.category, d.hijriDate, d.mauze, d.language].where((s) => s.isNotEmpty);
    return ListTile(
      leading: Icon(iconFor(d.extension)),
      title: Text(d.title,
          textDirection: dirOf(d.title), style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text(meta.join(' · '), textDirection: dirOf(meta.join(' '))),
      onTap: () => _open(d),
      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
        Chip(
          label: Text(d.status),
          labelStyle: TextStyle(color: statusColor(d.status), fontSize: 12),
          side: BorderSide(color: statusColor(d.status)),
          visualDensity: VisualDensity.compact,
        ),
        PopupMenuButton<String>(
          onSelected: (v) => switch (v) {
            'open' => _open(d),
            'edit' => _edit(d),
            'share' => _share(d),
            _ => _delete(d),
          },
          itemBuilder: (_) => const [
            PopupMenuItem(value: 'open', child: Text('Open')),
            PopupMenuItem(value: 'edit', child: Text('Edit details')),
            PopupMenuItem(value: 'share', child: Text('Copy share link')),
            PopupMenuItem(value: 'delete', child: Text('Delete')),
          ],
        ),
      ]),
    );
  }

  Widget _empty() => Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.upload_file_outlined, size: 56),
          const SizedBox(height: 12),
          Text(_query.isEmpty && _total == 0
              ? 'Drag files here, or click "Add documents"'
              : 'No documents match'),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Scaffold(
      body: Row(children: [
        _sidebar(),
        Expanded(
          child: Column(children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: Row(children: [
                Expanded(
                  child: TextField(
                    decoration: const InputDecoration(
                      prefixIcon: Icon(Icons.search),
                      hintText: 'Search title, tags, Mauze, notes, file name…',
                      border: OutlineInputBorder(),
                    ),
                    onChanged: (v) {
                      _query = v;
                      _reload();
                    },
                  ),
                ),
                const SizedBox(width: 12),
                FilledButton.icon(
                  onPressed: _pickAndAdd,
                  icon: const Icon(Icons.add),
                  label: const Text('Add documents'),
                ),
              ]),
            ),
            Expanded(
              child: DropTarget(
                onDragEntered: (_) => setState(() => _dragging = true),
                onDragExited: (_) => setState(() => _dragging = false),
                onDragDone: (detail) {
                  setState(() => _dragging = false);
                  _addFiles(detail.files.map((f) => f.path).toList());
                },
                child: Container(
                  margin: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: _dragging ? cs.primary : cs.outlineVariant,
                      width: _dragging ? 2 : 1,
                    ),
                  ),
                  child: _docs.isEmpty
                      ? _empty()
                      : ListView.separated(
                          itemCount: _docs.length,
                          separatorBuilder: (_, __) => const Divider(height: 1),
                          itemBuilder: (_, i) => _tile(_docs[i]),
                        ),
                ),
              ),
            ),
          ]),
        ),
      ]),
    );
  }
}
