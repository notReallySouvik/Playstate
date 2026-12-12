const { handleApi } = require('../../lib/api');
module.exports = (req, res) => handleApi(req, res, '/api/igdb/time', new URL(req.url, 'https://playstate.invalid').searchParams);
