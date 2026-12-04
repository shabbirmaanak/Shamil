import 'dart:convert';
import 'dart:io';

import 'package:mime/mime.dart';
import 'package:shelf/shelf.dart';
import 'package:shelf/shelf_io.dart' as io;
import 'package:shelf_router/shelf_router.dart';

import 'db.dart';
import 'models.dart';
import 'storage.dart';

/// Small web server inside the app. It runs only while "Phone access" is on,
/// so documents are reachable only while this computer is on.
class PhoneServer {
  PhoneServer(this.db, this.lib);
  final AppDb db;
  final Library lib;

  static const port = 8787;
  HttpServer? _server;
  final _sessions = <String>{};
  int _fails = 0;
  DateTime? _lockedUntil;

  bool get running => _server != null;

  Future<void> start() async {
    if (_server != null) return;
    final router = Router()
      ..get('/', _home)
      ..post('/login', _login)
      ..get('/api/docs', (Request r) {
        if (!_authed(r)) return Response(401);
        final q = r.url.queryParameters;
        final c = q['c'] ?? '';
        final docs = db.search(query: q['q'] ?? '', category: c.isEmpty ? null : c);
        return Response.ok(jsonEncode(docs.map((d) => d.toJson()).toList()),
            headers: {'content-type': 'application/json; charset=utf-8'});
      })
      ..get('/file/<id|[0-9]+>', (Request r, String id) {
        if (!_authed(r)) return Response.found('/');
        return _sendDoc(db.byId(int.parse(id)),
            download: r.url.queryParameters['dl'] == '1');
      })
      ..get('/s/<token>', (Request r, String token) => _sendDoc(db.docForShare(token)));
    _server = await io.serve(router.call, InternetAddress.anyIPv4, port);
  }

  Future<void> stop() async {
    await _server?.close(force: true);
    _server = null;
    _sessions.clear();
  }

  /// Best guess at this computer's address on the home/office Wi-Fi.
  static Future<String?> lanAddress() async {
    final ifs = await NetworkInterface.list(type: InternetAddressType.IPv4);
    final all = [for (final i in ifs) ...i.addresses.where((a) => !a.isLoopback)];
    for (final a in all) {
      final s = a.address;
      if (s.startsWith('192.168.') || s.startsWith('10.') || s.startsWith('172.')) return s;
    }
    return all.isEmpty ? null : all.first.address;
  }

  bool _authed(Request r) {
    final m = RegExp(r'kh=([A-Za-z0-9_\-]+)').firstMatch(r.headers['cookie'] ?? '');
    return m != null && _sessions.contains(m.group(1));
  }

  Response _html(String body) =>
      Response.ok(body, headers: {'content-type': 'text/html; charset=utf-8'});

  Response _home(Request r) {
    if (_authed(r)) {
      final cats = kCategories.map((c) => '<option>$c</option>').join();
      return _html(_appHtml.replaceFirst('__CATS__', cats));
    }
    final err = r.url.queryParameters['err'];
    final msg = err == 'locked'
        ? 'Too many wrong tries. Wait 5 minutes.'
        : err == '1'
            ? 'Wrong PIN.'
            : '';
    return _html(_loginHtml.replaceFirst('__MSG__', msg));
  }

  Future<Response> _login(Request r) async {
    if (_lockedUntil != null && DateTime.now().isBefore(_lockedUntil!)) {
      return Response.found('/?err=locked');
    }
    final body = Uri.splitQueryString(await r.readAsString());
    final pin = db.setting('pin') ?? '';
    if (pin.isNotEmpty && body['pin'] == pin) {
      _fails = 0;
      final t = randomToken();
      _sessions.add(t);
      return Response.found('/',
          headers: {'set-cookie': 'kh=$t; HttpOnly; SameSite=Strict; Path=/'});
    }
    if (++_fails >= 5) {
      _fails = 0;
      _lockedUntil = DateTime.now().add(const Duration(minutes: 5));
    }
    return Response.found('/?err=1');
  }

  Response _sendDoc(Doc? d, {bool download = false}) {
    if (d == null) return Response.notFound('Not found, or the link has expired.');
    final f = File(lib.abs(d.filePath));
    if (!f.existsSync()) return Response.notFound('File is missing from the library.');
    final name = Uri.encodeComponent(d.originalName);
    return Response.ok(f.openRead(), headers: {
      'content-type': lookupMimeType(f.path) ?? 'application/octet-stream',
      'content-length': '${f.lengthSync()}',
      'content-disposition': "${download ? 'attachment' : 'inline'}; filename*=UTF-8''$name",
    });
  }
}

const _style = '''
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font-family:system-ui,-apple-system,sans-serif;margin:0;background:#f6f4ef;color:#222}
header{background:#1f4e45;color:#fff;padding:14px 16px;font-weight:600;font-size:18px}
input,select,button{font-size:16px;padding:10px;border:1px solid #ccc;border-radius:8px}
button{background:#1f4e45;color:#fff;border:0}
.bar{display:flex;gap:8px;padding:12px}.bar input{flex:1;min-width:0}
.doc{background:#fff;margin:0 12px 10px;padding:12px;border-radius:10px;box-shadow:0 1px 2px #0002}
.t{font-weight:600;font-size:17px}.m{color:#666;font-size:13px;margin-top:4px}
.a{margin-top:8px;display:flex;gap:18px}a{color:#1f4e45}.err{color:#b00020}
</style>''';

const _loginHtml = '''<!doctype html><html><head>$_style<title>Khidmat Archive</title></head>
<body><header>Khidmat Archive</header>
<form method="post" action="/login" style="padding:24px;display:flex;flex-direction:column;gap:12px;max-width:320px">
<label>Enter PIN</label><input name="pin" type="password" inputmode="numeric" autofocus>
<button type="submit">Open</button><div class="err">__MSG__</div></form></body></html>''';

const _appHtml = '''<!doctype html><html><head>$_style<title>Khidmat Archive</title></head>
<body><header>Khidmat Archive</header>
<div class="bar"><input id="q" placeholder="Search…" dir="auto">
<select id="c"><option value="">All</option>__CATS__</select></div>
<div id="list"></div>
<script>
const q=document.getElementById('q'),c=document.getElementById('c'),list=document.getElementById('list');let t;
async function load(){
  const r=await fetch('/api/docs?q='+encodeURIComponent(q.value)+'&c='+encodeURIComponent(c.value));
  if(r.status==401){location.reload();return}
  const docs=await r.json();list.innerHTML='';
  if(!docs.length){list.innerHTML='<p style="padding:16px;color:#666">No documents found.</p>';return}
  for(const d of docs){
    const el=document.createElement('div');el.className='doc';
    const ti=document.createElement('div');ti.className='t';ti.dir='auto';ti.textContent=d.title;
    const m=document.createElement('div');m.className='m';m.dir='auto';
    m.textContent=[d.category,d.hijriDate,d.mauze,d.status].filter(Boolean).join(' · ');
    const a=document.createElement('div');a.className='a';
    a.innerHTML='<a href="/file/'+d.id+'">Open</a><a href="/file/'+d.id+'?dl=1">Download</a>';
    el.append(ti,m,a);list.append(el);
  }
}
q.oninput=()=>{clearTimeout(t);t=setTimeout(load,250)};c.onchange=load;load();
</script></body></html>''';
