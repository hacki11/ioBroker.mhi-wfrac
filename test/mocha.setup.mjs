// Don't silently swallow unhandled rejections
process.on("unhandledRejection", e => {
    throw e;
});

// Unused: project tests use node:assert/strict instead of Chai.
// import * as chai from "chai";
// import sinonChai from "sinon-chai";
// import chaiAsPromised from "chai-as-promised";

// const { should, use } = chai;

// should();
// use(sinonChai);
// use(chaiAsPromised);
