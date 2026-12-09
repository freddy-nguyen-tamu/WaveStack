"""Real Chromium IDB across reload, with no external provider traffic."""
import unittest
from pathlib import Path
import shutil
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class ResumeStorage(unittest.TestCase):
    def test_persistent_receipts_and_legacy(self):
        with sync_playwright() as p:
            browser=p.chromium.launch(executable_path=shutil.which('chromium'),headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
            page=browser.new_page()
            def serve(route):
                name=route.request.url.split('/')[-1]
                if name in ('history.mjs','git.mjs','codec.mjs'):
                    route.fulfill(status=200,content_type='text/javascript',body=(ROOT/'reusable/encrypt'/name).read_text())
                else: route.fulfill(status=200,content_type='text/html',body='<!doctype html><title>resume fixture</title>')
            page.route('https://resume-fixture.test/**',serve)
            try:
                page.goto('https://resume-fixture.test/')
            except Exception as e:
                if 'ERR_BLOCKED_BY_ADMINISTRATOR' in str(e):
                    browser.close(); self.skipTest('Browser sandbox blocks fixture navigation')
                raise
            page.evaluate("""async()=>{const {metadataCache}=await import('/history.mjs');const {fileReceipt}=await import('/git.mjs');const row={repo:'test-vol-001',path:'chapters/1/a.png',sha:'a'.repeat(64)};await metadataCache('owner:browser-save-v1').set('test:test-vol-001',{done:1504,tree:'b'.repeat(40),head:'c'.repeat(40),fingerprint:'plan'});await metadataCache('owner:browser-file-receipts-v1').setMany([[row.repo+'/'+row.path,fileReceipt(row,true,'d'.repeat(40),123)]]);}""")
            page.reload()
            data=page.evaluate("""async()=>{const {metadataCache}=await import('/history.mjs');const {receiptMatches}=await import('/git.mjs');const row={repo:'test-vol-001',path:'chapters/1/a.png',sha:'a'.repeat(64)},receipt=await metadataCache('owner:browser-file-receipts-v1').get(row.repo+'/'+row.path),old=await metadataCache('owner:browser-save-v1').get('test:test-vol-001');return {done:old?.done,match:receiptMatches(receipt,row,true,{sha:'d'.repeat(40),size:123}),changed:receiptMatches(receipt,row,true,{sha:'e'.repeat(40),size:123})};}""")
            self.assertEqual(data,{'done':1504,'match':True,'changed':False})
            browser.close()
if __name__=='__main__':unittest.main()
