"""Run the saved preview in the Linux WebKitGTK engine with network access blocked."""
import json
import sys
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2

mount, check = json.load(sys.stdin)
window = Gtk.OffscreenWindow()
window.set_default_size(1168, 833)
view = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
view.get_settings().set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER)
window.add(view)
window.show_all()
result = None


def done(view, task):
    global result
    try:
        result = json.loads(view.evaluate_javascript_finish(task).to_string())
    finally:
        Gtk.main_quit()


def mounted(view, task):
    view.evaluate_javascript_finish(task)
    GLib.timeout_add(150, view.evaluate_javascript, check, -1, None, None, None, done)


def loaded(view, event):
    if event == WebKit2.LoadEvent.FINISHED:
        view.evaluate_javascript(mount, -1, None, None, None, mounted)


view.connect("load-changed", loaded)
view.load_html("""<!doctype html><meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
  <body><div id="__cf_root"></div></body>""", None)
GLib.timeout_add_seconds(12, Gtk.main_quit)
Gtk.main()
if result is None:
    sys.exit("WebKitGTK failed to inspect the saved preview.")
print(json.dumps(result))
