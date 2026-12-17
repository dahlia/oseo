function run() {
  const object = {
    toString() {
      console.log("hook entered");
      const allocated = { text: " /" };
      const encoded = encodeURIComponent(allocated.text);
      console.log("nested Encode returned", encoded);
      return encoded;
    },
  };
  const result = encodeURI(object);
  console.log(result);
}
run();
