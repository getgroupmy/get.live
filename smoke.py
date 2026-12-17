"""Run on a disposable local instance only."""
import os
from playwright.sync_api import sync_playwright

base='http://127.0.0.1:8170'
with sync_playwright() as pw:
    browser=pw.chromium.launch()
    page=browser.new_page()
    page.set_default_timeout(5000)
    page.on('pageerror',lambda e: print(e))
    page.on('dialog',lambda d: (print(d.message),d.accept()))
    public=browser.new_context(viewport={'width':390,'height':844})
    page.goto(base+'/admin')
    page.fill('#setup [name=key]',os.environ['ADMIN_KEY'])
    for k,v in dict(full='Test Owner',name='chief',email='owner@example.test',password='temporary password',confirm='temporary password').items():
        page.fill(f'#setup [name={k}]',v)
    page.click('#setup button')
    page.click('text=Continue to Studio')
    page.set_input_files('[name=file]','/tmp/test.mp4')
    page.click('#upload button')
    page.fill('[name=title]','Test <video>')
    uid=page.url.split('=')[1]
    media=base+'/media?id='+uid
    assert public.request.get(media).status==404
    assert public.request.post(base+'/delete?id='+uid,headers={'Origin':base}).status==401
    page.select_option('[name=status]','public')
    page.click('#save button')
    page.wait_for_selector('text=Preview')
    assert page.request.post(base+'/delete?id='+uid,headers={'Origin':'https://example.org'}).status==403
    assert public.request.get(media,headers={'Range':'bytes=0-5'}).status==206
    p=public.new_page()
    p.goto(base)
    p.click('.card')
    p.wait_for_selector('video')
    p.eval_on_selector('video','v=>v.play()')
    p.fill('textarea','Great clip')
    p.click('form button')
    p.wait_for_function("document.querySelector('textarea').value===''")
    page.reload()
    page.click('text=Approve')
    page.wait_for_selector('text=Remove')
    p.reload()
    p.wait_for_selector('text=Great clip')
    assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.click('text=Delete')
    page.wait_for_selector('text=0 titles')
    assert public.request.get(media).status==404
    print('PASS')
