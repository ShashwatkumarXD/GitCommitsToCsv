require('dotenv').config();
const axios = require('axios');
const { Parser } = require('json2csv');
const cloudinary = require('cloudinary').v2;
const fs = require('fs');
const { Readable } = require('stream');


cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
});

// Debug: verify config loaded
const cfg = cloudinary.config();
console.log('Cloudinary config:', {
    cloud_name: cfg.cloud_name,
    api_key: cfg.api_key,
    api_secret: cfg.api_secret ? cfg.api_secret.slice(0, 4) + '***' : 'MISSING'
});



function uploadToCloudinary(buffer, options) {
    return new Promise((resolve, reject) => {
        const uploadStream = cloudinary.uploader.upload_stream(options, (error, result) => {
            if (error) return reject(error);
            resolve(result);
        });
        const readable = Readable.from(buffer);
        readable.pipe(uploadStream);
    });
}

/**
 * Fetch all commits with pagination (GitHub returns max 100 per page).
 */
async function fetchAllCommits(params) {
    let page = 1;
    let allCommits = [];

    while (true) {
        const response = await axios.get(
            `${process.env.GITHUB_REPO_URL}/commits`,
            {
                headers: {
                    'Authorization': `Bearer ${process.env.GITHUB_TOKEN}`
                },
                params: { ...params, per_page: 100, page }
            }
        );

        if (response.data.length === 0) break;

        allCommits = allCommits.concat(response.data);
        console.log(`  Page ${page}: fetched ${response.data.length} commits`);

        if (response.data.length < 100) break; // last page
        page++;
    }

    return allCommits;
}

async function main() {
    try {
        // Read date range from env
        let since = process.env.SINCE_DATE?.trim() || null;
        let until = process.env.UNTIL_DATE?.trim() || null;

        // Build query params
        const params = { sha: 'uat' };
        if (since) params.since = `${since}T00:00:00Z`;
        if (until) params.until = `${until}T23:59:59Z`;

        const authorEmail = process.env.AUTHOR_EMAIL?.trim() || null;
        if (authorEmail) {
            params.author = authorEmail; // GitHub API server-side filter
        }

        console.log('\nDate range:', since || '(beginning)', '→', until || '(latest)');
        if (authorEmail) console.log('Filtering by author email:', authorEmail);
        console.log('Fetching commits from GitHub API...');

        const allData = await fetchAllCommits(params);

        // Client-side filter for exact email match (GitHub's author param matches loosely)
        let commits = allData.map(item => item.commit);
        if (authorEmail) {
            commits = commits.filter(c => c.author?.email === authorEmail);
        }

        // Ignore merge pull request commits
        commits = commits.filter(c => !/Merge pull request/i.test(c.message));

        const locale = process.env.LOCALE?.trim() || 'en-IN';
        const formatDate = (dateStr) => {
            if (!dateStr) return '';
            return new Date(dateStr).toLocaleDateString(locale, {
                year: 'numeric', month: '2-digit', day: '2-digit'
            });
        };

        const flattenedCommits = commits.map(commit => ({
            author_name: commit.author?.name,
            author_email: commit.author?.email,
            author_date: formatDate(commit.author?.date),
            committer_name: commit.committer?.name,
            committer_email: commit.committer?.email,
            committer_date: formatDate(commit.committer?.date),
            message: commit.message,
            tree_sha: commit.tree?.sha,
            tree_url: commit.tree?.url,
            url: commit.url,
            comment_count: commit.comment_count,
            verification_verified: commit.verification?.verified,
            verification_reason: commit.verification?.reason,
            verification_signature: commit.verification?.signature,
            verification_payload: commit.verification?.payload,
            verification_verified_at: commit.verification?.verified_at
        }));

        console.log(`\nTotal commits fetched: ${commits.length}. Converting to CSV...`);
        const json2csvParser = new Parser();
        const csvData = json2csvParser.parse(flattenedCommits);

        // Build dynamic filename: <repo>_<branch>_<since>_to_<until>
        const repoName = process.env.GITHUB_REPO_URL.split('/').pop();
        const branch = process.env.GITHUB_BRANCH || 'uat';
        const fromLabel = since || 'start';
        const toLabel  = until || 'latest';
        const fileName = `${repoName}_${branch}_${fromLabel}_to_${toLabel}`;

        // Also save locally for reference
        fs.writeFileSync(`./${fileName}.csv`, csvData);
        console.log(`CSV saved locally as ${fileName}.csv`);

        console.log('Pushing to Cloudinary...');
        const csvBuffer = Buffer.from(csvData, 'utf-8');
        const uploadResult = await uploadToCloudinary(csvBuffer, {
            resource_type: 'raw',
            public_id: fileName,
            format: 'csv',
            overwrite: true
        });

        console.log('\nSuccessfully uploaded! Here is the URL:');
        console.log(uploadResult.secure_url);

    } catch (error) {
        console.error('An error occurred:', error.message || error);
        if (error.http_code) console.error('Cloudinary HTTP code:', error.http_code);
    }
}

main();
