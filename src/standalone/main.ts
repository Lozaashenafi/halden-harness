import { applicationServer } from "./server.js";
const { server, host, port } = applicationServer(process.cwd(), process.env);
server.listen(port, host, () => console.log(JSON.stringify(server.address())));
