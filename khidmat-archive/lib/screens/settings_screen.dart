import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../server.dart';
import '../services.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final _pin = TextEditingController(text: services.db.setting('pin') ?? '');
  String? _ip;

  @override
  void initState() {
    super.initState();
    PhoneServer.lanAddress().then((v) {
      if (mounted) setState(() => _ip = v);
    });
  }

  @override
  void dispose() {
    _pin.dispose();
    super.dispose();
  }

  void _snack(String m) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));
  }

  void _savePin() {
    final v = _pin.text.trim();
    if (!RegExp(r'^\d{4,8}$').hasMatch(v)) {
      _snack('PIN must be 4 to 8 digits.');
      return;
    }
    services.db.setSetting('pin', v);
    _snack('PIN saved.');
  }

  Future<void> _togglePhone(bool on) async {
    final db = services.db;
    if (on) {
      if ((db.setting('pin') ?? '').length < 4) {
        _snack('Save a PIN first.');
        return;
      }
      try {
        await services.server.start();
        db.setSetting('phone', '1');
      } catch (e) {
        _snack('Could not turn on phone access: $e');
      }
    } else {
      await services.server.stop();
      db.setSetting('phone', '0');
    }
    if (mounted) setState(() {});
  }

  Future<void> _backup() async {
    final dir = await FilePicker.platform
        .getDirectoryPath(dialogTitle: 'Choose where to save the backup');
    if (dir == null) return;
    try {
      services.db.checkpoint();
      _snack('Backup saved: ${services.lib.backup(dir)}');
    } catch (e) {
      _snack('Backup failed: $e');
    }
  }

  Widget _section(String s) => Padding(
        padding: const EdgeInsets.only(top: 28, bottom: 10),
        child: Text(s, style: Theme.of(context).textTheme.titleMedium),
      );

  @override
  Widget build(BuildContext context) {
    final running = services.server.running;
    final small = Theme.of(context).textTheme.bodySmall;
    final url = 'http://${_ip ?? 'this-computer'}:${PhoneServer.port}';

    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: ListView(
        padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 8),
        children: [
          _section('Library'),
          const Text('All documents are stored on this computer, in:'),
          const SizedBox(height: 6),
          Row(children: [
            Expanded(child: SelectableText(services.lib.root)),
            OutlinedButton(
              onPressed: () => launchUrl(Uri.directory(services.lib.root)),
              child: const Text('Open folder'),
            ),
          ]),
          _section('Phone access'),
          Row(children: [
            SizedBox(
              width: 220,
              child: TextField(
                controller: _pin,
                obscureText: true,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(
                    labelText: 'PIN (4 to 8 digits)', border: OutlineInputBorder()),
              ),
            ),
            const SizedBox(width: 12),
            OutlinedButton(onPressed: _savePin, child: const Text('Save PIN')),
          ]),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: running,
            onChanged: _togglePhone,
            title: const Text('Allow phone access while this computer is on'),
            subtitle: Text(running
                ? 'On your phone (same Wi-Fi), open $url and enter the PIN.'
                : 'Off. Nothing can be reached from outside this computer.'),
          ),
          Text(
            'Away from home or office? Install the free Tailscale app on this computer '
            'and on your phone, sign in to the same account, and use this computer\'s '
            'Tailscale address instead. Documents still never go to any cloud.',
            style: small,
          ),
          _section('Backup'),
          const Text('Saves every file and all details as one .zip file. '
              'Keep it on a USB drive or another computer.'),
          const SizedBox(height: 10),
          Align(
            alignment: Alignment.centerLeft,
            child: FilledButton.icon(
              onPressed: _backup,
              icon: const Icon(Icons.backup_outlined),
              label: const Text('Back up now'),
            ),
          ),
        ],
      ),
    );
  }
}
