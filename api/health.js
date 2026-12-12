const { handleApi } = require('../lib/api');
module.exports = (req, res) => handleApi(req, res, '/api/health', new URL(req.url, 'https://playstate.invalid').searchParams);
