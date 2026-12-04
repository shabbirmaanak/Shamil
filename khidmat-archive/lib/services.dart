import 'db.dart';
import 'server.dart';
import 'storage.dart';

class Services {
  Services(this.lib, this.db, this.server);
  final Library lib;
  final AppDb db;
  final PhoneServer server;
}

late final Services services;
