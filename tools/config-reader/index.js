const fs = require('fs');
const path = require('path');
const ini = require('ini');

const file = path.resolve(process.argv[2] || path.join(__dirname, 'sample.ini'));
const config = ini.parse(fs.readFileSync(file, 'utf-8'));
console.log(`설정 파일: ${file}`);
console.log(JSON.stringify(config, null, 2));
