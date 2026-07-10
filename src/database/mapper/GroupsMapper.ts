import Groups from "../entity/Groups";
import { BaseFTS5Mapper } from "../orm/BaseFTS5Mapper";
import xmlText from "./GroupsMapper.xml?raw";

class GroupsMapper extends BaseFTS5Mapper<Groups> {
  constructor() {
    super(Groups);
    this.loadSqlByText(xmlText);
  }
}

export default GroupsMapper;
