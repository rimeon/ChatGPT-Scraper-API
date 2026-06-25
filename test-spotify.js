const { chromium } = require('playwright-extra');
const stealth = require('puppeteer-extra-plugin-stealth')();
chromium.use(stealth);

(async () => {
    console.log('Launching browser...');
    const browser = await chromium.launch({
        headless: true,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled'
        ]
    });
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1280, height: 800 });

    const query = 'ar rahman sad songs';
    console.log(`Navigating to Spotify search tracks for "${query}"...`);
    await page.goto(`https://open.spotify.com/search/${encodeURIComponent(query)}/tracks`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000
    });
    
    console.log('Waiting 8 seconds for page load...');
    await new Promise(r => setTimeout(r, 8000));
    
    const tracks = await page.evaluate(() => {
        const rows = document.querySelectorAll('[data-testid="tracklist-row"]');
        const results = [];
        const seen = new Set();
        
        rows.forEach((row) => {
            const trackLinkNode = row.querySelector('a[href*="/track/"]');
            if (trackLinkNode) {
                const trackLink = trackLinkNode.href;
                if (seen.has(trackLink)) return;
                seen.add(trackLink);
                
                const trackName = trackLinkNode.innerText.trim();
                
                // Find artist links inside the same row
                const artistLinks = Array.from(row.querySelectorAll('a[href*="/artist/"]'));
                const artists = artistLinks.map(a => a.innerText.trim()).join(', ');
                
                // Also look for album links
                const albumLinkNode = row.querySelector('a[href*="/album/"]');
                const album = albumLinkNode ? albumLinkNode.innerText.trim() : '';
                
                results.push({
                    title: trackName,
                    artists: artists || 'Unknown',
                    album: album,
                    link: trackLink
                });
            }
        });
        
        return results;
    });
    
    console.log('Scraped unique tracks count:', tracks.length);
    console.log('Top 10 Tracks:', tracks.slice(0, 10));
    
    await browser.close();
    console.log('Done.');
})();
