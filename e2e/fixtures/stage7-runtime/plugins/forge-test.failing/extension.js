// e2e fixture (stage 7, plugins runtime): activation always fails.
exports.activate = function () {
    throw new Error('forge-test.failing: activation failure on purpose');
};
