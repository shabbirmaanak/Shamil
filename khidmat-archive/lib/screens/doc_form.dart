import 'package:flutter/material.dart';

import '../models.dart';
import '../ui_utils.dart';

/// Add/edit dialog. Returns the edited [Doc], or null on cancel.
class DocForm extends StatefulWidget {
  const DocForm({super.key, required this.initial, this.fileCount = 1});
  final Doc initial;
  final int fileCount;

  @override
  State<DocForm> createState() => _DocFormState();
}

class _DocFormState extends State<DocForm> {
  final _formKey = GlobalKey<FormState>();
  late final _title = TextEditingController(text: widget.initial.title);
  late final _hijri = TextEditingController(text: widget.initial.hijriDate);
  late final _mauze = TextEditingController(text: widget.initial.mauze);
  late final _tags = TextEditingController(text: widget.initial.tags);
  late final _notes = TextEditingController(text: widget.initial.notes);
  late String _category = widget.initial.category;
  late String _status = widget.initial.status;
  late String _language = widget.initial.language;

  @override
  void dispose() {
    for (final c in [_title, _hijri, _mauze, _tags, _notes]) {
      c.dispose();
    }
    super.dispose();
  }

  List<DropdownMenuItem<String>> _items(List<String> opts, String current) => [
        for (final o in {...opts, if (current.isNotEmpty) current})
          DropdownMenuItem(value: o, child: Text(o)),
      ];

  InputDecoration _dec(String label, [String? hint]) =>
      InputDecoration(labelText: label, hintText: hint, border: const OutlineInputBorder());

  /// Text field that switches to right-to-left when LSD/Arabic is typed.
  Widget _field(TextEditingController c, String label,
      {String? hint, int maxLines = 1, String? Function(String?)? validator}) {
    return ValueListenableBuilder<TextEditingValue>(
      valueListenable: c,
      builder: (_, v, __) => TextFormField(
        controller: c,
        textDirection: dirOf(v.text),
        maxLines: maxLines,
        validator: validator,
        decoration: _dec(label, hint),
      ),
    );
  }

  void _save() {
    if (!_formKey.currentState!.validate()) return;
    final i = widget.initial;
    Navigator.pop(
      context,
      Doc(
        id: i.id,
        title: _title.text.trim(),
        category: _category,
        status: _status,
        language: _language,
        hijriDate: _hijri.text.trim(),
        mauze: _mauze.text.trim(),
        tags: _tags.text.trim(),
        notes: _notes.text.trim(),
        filePath: i.filePath,
        originalName: i.originalName,
        sizeBytes: i.sizeBytes,
        addedAt: i.addedAt,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    const gap = SizedBox(height: 14, width: 14);
    final many = widget.fileCount > 1;
    final heading = widget.initial.id != null
        ? 'Edit document'
        : many
            ? 'Add ${widget.fileCount} documents'
            : 'Add document';

    return AlertDialog(
      title: Text(heading),
      content: SizedBox(
        width: 540,
        child: Form(
          key: _formKey,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (!many)
                  _field(_title, 'Title',
                      validator: (v) => (v ?? '').trim().isEmpty ? 'Enter a title' : null)
                else
                  Text('Titles will come from the file names. '
                      'The details below apply to all ${widget.fileCount} files.'),
                gap,
                Row(children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      value: _category,
                      items: _items(kCategories, _category),
                      onChanged: (v) => setState(() => _category = v!),
                      decoration: _dec('Category'),
                    ),
                  ),
                  gap,
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      value: _status,
                      items: _items(kStatuses, _status),
                      onChanged: (v) => setState(() => _status = v!),
                      decoration: _dec('Status'),
                    ),
                  ),
                ]),
                gap,
                Row(children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      value: _language.isEmpty ? null : _language,
                      items: _items(kLanguages, _language),
                      onChanged: (v) => setState(() => _language = v ?? ''),
                      decoration: _dec('Language'),
                    ),
                  ),
                  gap,
                  Expanded(child: _field(_hijri, 'Hijri date', hint: 'e.g. 12 Ramadan 1447')),
                ]),
                gap,
                _field(_mauze, 'Mauze / Majlis'),
                gap,
                _field(_tags, 'Tags', hint: 'comma separated, e.g. Ashara, Imamat'),
                gap,
                _field(_notes, 'Notes / review comments', maxLines: 4),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(onPressed: _save, child: const Text('Save')),
      ],
    );
  }
}
