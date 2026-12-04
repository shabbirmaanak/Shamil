import 'package:flutter/material.dart';

import 'db.dart';
import 'screens/home_screen.dart';
import 'server.dart';
import 'services.dart';
import 'storage.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final lib = await Library.openDefault();
  final db = AppDb.open(lib.dbPath);
  services = Services(lib, db, PhoneServer(db, lib));

  // Turn phone access back on if it was on last time.
  if (db.setting('phone') == '1' && (db.setting('pin') ?? '').isNotEmpty) {
    try {
      await services.server.start();
    } catch (_) {
      db.setSetting('phone', '0');
    }
  }
  runApp(const KhidmatApp());
}

class KhidmatApp extends StatelessWidget {
  const KhidmatApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Khidmat Archive',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorSchemeSeed: const Color(0xFF1F4E45),
        useMaterial3: true,
      ),
      home: const HomeScreen(),
    );
  }
}
