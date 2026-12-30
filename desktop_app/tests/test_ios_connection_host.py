"""Windows launcher lifetime test with real child processes and no phone access."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest


@unittest.skipUnless(sys.platform == 'win32', 'Windows process lifetime integration')
class ConnectionHostTests(unittest.TestCase):
    def test_stopping_gui_launcher_closes_node_and_its_children(self):
        import win32api
        import win32event

        source = Path(__file__).resolve().parents[1] / 'scripts' / 'ios-connection-host.py'
        node = shutil.which('node.exe')
        self.assertIsNotNone(node)
        with tempfile.TemporaryDirectory(prefix='ios-host-', dir=r'D:\CodexData\CodexDownloads') as temp:
            root = Path(temp)
            tools = root / 'ios-tools'
            tools.mkdir()
            os.link(node, tools / 'node.exe')
            shutil.copyfile(source, root / source.name)
            (tools / 'start-remotexpc.mjs').write_text('''
                import {spawn} from 'node:child_process';
                import fs from 'node:fs';
                const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
                fs.writeFileSync('children.json',JSON.stringify([process.pid,child.pid]));
                setInterval(()=>{},1000);
            ''', encoding='utf-8')
            handles = []
            launcher = subprocess.Popen([str(Path(sys.executable).with_name('pythonw.exe')), '-I', '-B', str(root / source.name)],
                env={**os.environ, 'LOCALAPPDATA':temp, 'NODE_OPTIONS':'--invalid-autovinted-test-option'},
                creationflags=subprocess.CREATE_NO_WINDOW)
            try:
                for _ in range(100):
                    if (tools / 'children.json').exists():
                        break
                    self.assertIsNone(launcher.poll(), list(root.rglob('*.log')))
                    time.sleep(.1)
                pids=json.loads((tools / 'children.json').read_text())
                handles=[win32api.OpenProcess(0x100001, False, pid) for pid in pids]
                launcher.terminate()
                launcher.wait(timeout=5)
                for handle in handles:
                    self.assertEqual(win32event.WaitForSingleObject(handle,5000),0,'Connection descendant survived launcher exit')
            finally:
                if launcher.poll() is None:
                    launcher.terminate()
                    launcher.wait(timeout=5)
                for handle in handles:
                    if win32event.WaitForSingleObject(handle,0) != 0:
                        win32api.TerminateProcess(handle,1)
                    handle.Close()


if __name__ == '__main__':
    unittest.main()
